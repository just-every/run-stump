import { isRedditUrl, parseHttpUrl, canonicalUrl } from '../lib/discovery/index.ts'
import { htmlToText } from '../lib/discovery/text.ts'
import { Brand24ReportError, checkMentionLimit, readMentionSheets, type MentionSheet } from './brand24-workbook.ts'

const HEADINGS = {
  url: ['url', 'link', 'mention url', 'mention link', 'source url', 'source link', 'link to mention', 'address', 'entry address'],
  date: ['date', 'date and time', 'date time', 'published', 'published at', 'publication date', 'date of publication', 'mention date', 'mention created date', 'mention created date day', 'created at', 'created date', 'time'],
  title: ['title', 'mention title', 'entry title'],
  text: ['content', 'mention content', 'mention text', 'text', 'snippet', 'description', 'entry content'],
  author: ['author', 'author name', 'author username', 'username'],
  category: ['category', 'mention category', 'source type'],
} as const

export interface Mention {
  url: string
  url_key: string
  published_at: number
  title: string | null
  text: string | null
  author: string | null
}

const heading = (text: string) => text.trim().toLowerCase().replace(/[\s_/-]+/g, ' ')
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

const plain = (value: string, limit: number) => htmlToText(value).slice(0, limit) || null

export function readBrand24(bytes: Uint8Array) {
  const sheets = readMentionSheets(bytes)
  for (const { rows, date1904 } of sheets) {
    for (const [index, row] of rows.slice(0, 15).entries()) {
      const fields = columns(row)
      if (fields) return readRows(rows.slice(index + 1), fields, date1904)
    }
  }
  throw new Brand24ReportError('No mention rows were found. Download the Excel report from the Brand24 project’s Mentions dashboard.')
}

function readRows(rows: MentionSheet['rows'], fields: NonNullable<ReturnType<typeof columns>>, date1904: boolean) {
  checkMentionLimit(rows.length)
  const mentions: Mention[] = []
  const authors = new Set<string>()
  const rejected: Array<{ row: number; reason: string }> = []
  const seen = new Set<string>()
  let linksOnly = 0
  for (const { cells, number: row } of rows) {
    if (![...cells.values()].some(cell => cell.value.trim() || cell.link)) continue
    const cell = cells.get(fields.url)
    const url = parseHttpUrl(cell?.link ?? cell?.value ?? '')
    const published_at = dateOf(cells.get(fields.date), date1904)
    const url_key = url ? canonicalUrl(url.href) : ''
    const reddit = (url && isRedditUrl(url.href)) || isRedditUrl(url_key) || cells.get(fields.category)?.value.trim().toLowerCase() === 'reddit'
    const author = plain(cells.get(fields.author)?.value ?? '', 300)
    if (author) authors.add(author)
    if (reddit && [fields.title, fields.text, fields.author].some(field => cells.get(field)?.value.trim())) {
      throw new Brand24ReportError('The report contains Reddit text. Exclude Reddit in Brand24, or clear the Reddit titles, text and authors in the workbook before uploading it.')
    }
    if (!url || url.username || url.password || url.href.length > 2_000) {
      rejected.push({ row, reason: 'No usable mention URL. Brand24 may withhold links for some social sources.' })
      continue
    }
    if (published_at === null) {
      rejected.push({ row, reason: 'The mention date is missing or invalid.' })
      continue
    }
    if (seen.has(url_key)) {
      rejected.push({ row, reason: 'This mention URL already appears earlier in the report.' })
      continue
    }
    seen.add(url_key)
    if (reddit) linksOnly++
    mentions.push({
      url: reddit ? url_key : url.href, url_key, published_at,
      title: reddit ? null : plain(cells.get(fields.title)?.value ?? '', 500),
      text: reddit ? null : plain(cells.get(fields.text)?.value ?? '', 4_000),
      author: reddit ? null : author,
    })
  }
  return { mentions, rejected, linksOnly, authors: [...authors] }
}
