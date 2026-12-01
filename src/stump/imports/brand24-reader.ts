import { isRedditUrl, parseHttpUrl, canonicalUrl } from '../lib/discovery/index.ts'
import { htmlToText, truncateGraphemes } from '../lib/discovery/text.ts'
import { Brand24ReportError, checkMentionLimit, readMentionSheets, type MentionSheet } from './brand24-workbook.ts'

const HEADINGS = {
  url: ['url', 'link', 'mention url', 'mention link', 'source url', 'source link', 'link to mention', 'address', 'entry address'],
  date: ['date and time', 'date time', 'mention created date', 'published at', 'date', 'published', 'publication date', 'date of publication', 'mention date', 'mention created date day', 'created at', 'created date', 'time'],
  title: ['title', 'mention title', 'entry title'],
  text: ['content', 'mention content', 'mention text', 'text', 'snippet', 'description', 'entry content'],
  author: ['author', 'author name', 'author username', 'username'],
  category: ['category', 'mention category', 'source type'],
} as const

export interface Mention {
  url: string
  url_key: string
  published_at: number | null
  title: string | null
  text: string | null
  author: string | null
}

const heading = (text: string) => text.toLowerCase().replace(/[\s_/()-]+/g, ' ').trim()
function columns(row: MentionSheet['rows'][number]) {
  const byHeading = new Map([...row.cells].map(([col, cell]) => [heading(cell.value), col]))
  const find = (names: readonly string[]) => names.map(name => byHeading.get(name)).find(Boolean) ?? ''
  const result = {
    url: find(HEADINGS.url), date: find(HEADINGS.date), title: find(HEADINGS.title), text: find(HEADINGS.text),
    author: find(HEADINGS.author), category: find(HEADINGS.category),
  }
  return result.url && result.date ? result : null
}

function dateOf(cell: { value: string; numeric: boolean } | undefined, date1904: boolean): number | null {
  const raw = cell?.value.trim()
  if (!raw) return null
  if (cell?.numeric && /^\d+(?:\.\d+)?$/.test(raw)) {
    const serial = Number(raw)
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30)
    return serial >= 0 && serial < 2_958_000 && (date1904 || Math.floor(serial) !== 60) ? epoch + Math.round(serial * 86_400_000) : null
  }
  const parts = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(?:\s?(Z|[+-]\d{2}:?\d{2}))?)?$/i.exec(raw)
  if (!parts) return null
  const day = new Date(parts[1]!)
  if (!Number.isFinite(+day) || day.toISOString().slice(0, 10) !== parts[1]) return null
  const time = Date.parse(`${parts[1]}T${parts[2] ?? '00:00:00'}${parts[3] ?? 'Z'}`)
  return Number.isFinite(time) && !parts[2]?.startsWith('24:') ? time : null
}

export function readBrand24(bytes: Uint8Array) {
  const mentions: Mention[] = []
  const authors = new Set<string>()
  const urls = new Set<string>()
  const omittedColumns = new Set<string>()
  const rejected: Array<{ sheet: number; row: number; reason: string }> = []
  const seen = new Set<string>()
  let mentionSheets = 0
  let ignoredSheets = 0
  let rowsRead = 0
  let linksOnly = 0
  let shortenedFields = 0
  let protectedReddit = false
  const clip = (text: string, limit: number) => {
    const result = truncateGraphemes(text, limit)
    if (result !== text) shortenedFields++
    return result || null
  }

  for (const { number: sheet, rows, date1904 } of readMentionSheets(bytes)) {
    const layouts = rows.slice(0, 15).map(columns)
    const headerIndex = layouts.findIndex(layout => layout !== null)
    const fields = layouts[headerIndex]
    if (!fields) { ignoredSheets++; continue }
    mentionSheets++
    const header = rows[headerIndex]!.cells
    const imported = new Set([fields.url, fields.date, fields.title, fields.text, fields.author])
    for (const { cells, number: row } of rows.slice(headerIndex + 1)) {
      if (![...cells.values()].some(cell => cell.value.trim() || cell.link)) continue
      checkMentionLimit(++rowsRead)
      const cell = cells.get(fields.url)
      const url = parseHttpUrl(cell?.link ?? cell?.value ?? '')
      const published_at = dateOf(cells.get(fields.date), date1904)
      const url_key = url ? canonicalUrl(url.href) : ''
      const reddit = (url && isRedditUrl(url.href)) || isRedditUrl(url_key) || cells.get(fields.category)?.value.trim().toLowerCase() === 'reddit'
      const author = htmlToText(cells.get(fields.author)?.value ?? '')
      if (author) authors.add(author)
      if (url_key) urls.add(url_key)
      if (reddit && [...cells].some(([column, item]) => column !== fields.url && column !== fields.date && column !== fields.category && (item.value.trim() || item.link))) {
        protectedReddit = true
      }
      const reason = !url || url.username || url.password || url.href.length > 2_000
        ? 'No usable mention URL. Brand24 may withhold links for some social sources.'
        : !reddit && published_at === null ? 'The mention date is missing or invalid.'
        : seen.has(url_key) ? 'This mention URL already appears earlier in the report.' : null
      if (reason) { rejected.push({ sheet, row, reason }); continue }
      for (const [column, item] of cells) {
        if (!imported.has(column) && (item.value.trim() || item.link)) {
          omittedColumns.add(htmlToText(header.get(column)?.value ?? '').slice(0, 120) || `Column ${column}`)
        }
      }
      seen.add(url_key)
      if (reddit) linksOnly++
      // Erasure accepts author names up to 300 characters, including any ellipsis.
      const authorPoints = [...author]
      const importedAuthor = reddit ? null : authorPoints.length > 300 ? `${authorPoints.slice(0, 299).join('')}…` : author || null
      if (importedAuthor && importedAuthor !== author) shortenedFields++
      if (importedAuthor) authors.add(importedAuthor)
      mentions.push({
        url: reddit ? url_key : url!.href, url_key, published_at: reddit ? null : published_at,
        title: reddit ? null : clip(htmlToText(cells.get(fields.title)?.value ?? ''), 500),
        text: reddit ? null : clip(htmlToText(cells.get(fields.text)?.value ?? ''), 4_000),
        author: importedAuthor,
      })
    }
  }
  if (!mentionSheets) throw new Brand24ReportError('No mention worksheet was found. Download the Excel report from the Brand24 project’s Mentions dashboard.')
  return { mentions, rejected, linksOnly, ignoredSheets, shortenedFields, omittedColumns: [...omittedColumns].sort(), authors: [...authors], urls: [...urls], protectedReddit }
}
