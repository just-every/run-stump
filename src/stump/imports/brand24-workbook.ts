import { unzipSync } from 'fflate'
import { parseXml, type XmlNode } from '../lib/discovery/xml.ts'

interface Cell { value: string; numeric: boolean; link?: string }
interface SheetRow { number: number; cells: Map<string, Cell> }
export interface MentionSheet { rows: SheetRow[]; date1904: boolean }

const MAX_EXPANDED_BYTES = 16 * 1024 * 1024
const MAX_MEMBERS = 128
const MAX_ROWS = 2_000
const decoder = new TextDecoder('utf-8', { fatal: true })
const children = (node: XmlNode | undefined, name: string) => node?.children.filter(item => item.local === name) ?? []
const child = (node: XmlNode | undefined, name: string) => node?.children.find(item => item.local === name)
const richText = (node: XmlNode) => child(node, 't')?.text ?? children(node, 'r').map(run => child(run, 't')?.text ?? '').join('')
const relationshipId = (node: XmlNode) => Object.entries(node.attrs).find(([key]) => key.endsWith(':id'))?.[1]

function relationships(root: XmlNode | undefined) {
  return new Map(children(root, 'Relationship').map(({ attrs }) => [attrs.Id, attrs]))
}

function openWorkbook(bytes: Uint8Array) {
  let size = 0
  const names = new Set<string>()
  const members = unzipSync(bytes, { filter({ name, originalSize }) {
    size += originalSize
    if (size > MAX_EXPANDED_BYTES || names.size >= MAX_MEMBERS) {
      throw new Error('The workbook is too large. Export a shorter date range from Brand24.')
    }
    if (names.has(name) || !/^(?:\[Content_Types\]\.xml|[A-Za-z0-9_./-]+\.(?:xml|rels))$/.test(name) || name.split('/').includes('..')) {
      throw new Error('Use the original Brand24 Excel report. The workbook contains an unsupported file.')
    }
    names.add(name)
    return true
  } })
  const parts = new Map<string, string>()
  for (const name of names) {
    const text = decoder.decode(members[name])
    if (/macroEnabled|vbaProject|externalLink|oleObject/i.test(name)
      || /<Relationship\b[^>]*\bType=["'][^"']*\/(?:externalLink|oleObject|package|vbaProject)["']/i.test(text)) {
      throw new Error('Use the original Brand24 Excel report without embedded workbooks or macros.')
    }
    parts.set(name, text)
  }
  return (name: string) => {
    const text = parts.get(name)
    return text === undefined ? undefined : parseXml(text)
  }
}

export function readMentionSheets(bytes: Uint8Array): MentionSheet[] {
  const part = openWorkbook(bytes)
  const workbook = part('xl/workbook.xml')
  if (!workbook || workbook.local !== 'workbook') throw new Error('Use the Brand24 Mentions Excel report (.xlsx).')
  const refs = relationships(part('xl/_rels/workbook.xml.rels'))
  const strings = children(part('xl/sharedStrings.xml'), 'si').map(richText)
  const date1904 = ['1', 'true'].includes(child(workbook, 'workbookPr')?.attrs.date1904 ?? '')
  const sheets = children(child(workbook, 'sheets'), 'sheet')
  const mentionSheets = sheets.filter(sheet => /mention/i.test(sheet.attrs.name ?? '') && !/reach|sentiment|category|daily/i.test(sheet.attrs.name ?? ''))
  return (mentionSheets.length ? mentionSheets : sheets).map(sheet => {
    const ref = refs.get(relationshipId(sheet))
    const target = ref?.Target?.replace(/^\/?xl\//, '') ?? ''
    if (ref?.TargetMode === 'External' || !/^worksheets\/[\w.-]+\.xml$/.test(target)) throw new Error('The workbook has an invalid worksheet reference.')
    const page = part(`xl/${target}`)
    const sheetRows = children(child(page, 'sheetData'), 'row')
    // Other report sheets contain charts and aggregates. Only sheets with mention headings use the row limit.
    const rows = sheetRows.map((node, index) => {
      const cells = new Map<string, Cell>()
      for (const entry of children(node, 'c')) {
        const column = /^([A-Z]{1,3})[1-9]\d*$/.exec(entry.attrs.r ?? '')?.[1]
        if (!column) continue
        const raw = child(entry, 'v')?.text ?? '', type = entry.attrs.t
        const inline = child(entry, 'is')
        const value = type === 's' ? strings[Number(raw)] ?? '' : type === 'inlineStr' && inline ? richText(inline) : raw
        cells.set(column, { value, numeric: !type || type === 'n' })
      }
      return { number: Number(node.attrs.r) || index + 1, cells }
    })
    const chartValues = children(child(page, 'hyperlinks'), 'hyperlink')
    if (chartValues.length) {
      const links = relationships(part(`xl/worksheets/_rels/${target.split('/').at(-1)}.rels`))
      const byNumber = new Map(rows.map(row => [row.number, row.cells]))
      for (const link of chartValues) {
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(link.attrs.ref ?? '')
        const relation = links.get(relationshipId(link))
        if (!ref || relation?.TargetMode !== 'External' || !relation.Type?.endsWith('/hyperlink') || !relation.Target) continue
        const cells = byNumber.get(Number(ref[2]))
        if (cells) cells.set(ref[1]!, { value: '', numeric: false, ...cells.get(ref[1]!), link: relation.Target })
      }
    }
    return { rows, date1904 }
  })
}

export function checkMentionLimit(rows: number) {
  if (rows > MAX_ROWS) throw new Error(`This report has more than ${MAX_ROWS.toLocaleString('en-US')} mention rows. Export a shorter date range from Brand24.`)
}
