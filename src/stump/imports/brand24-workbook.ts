import { unzipSync } from 'fflate'
import { assertNoCredentials, CredentialError } from '../../modules/import-kit/src/provenance/credentials.ts'
import { parseXml, type XmlNode } from '../lib/discovery/xml.ts'

export class Brand24ReportError extends Error {}

interface Cell { value: string; numeric: boolean; link?: string }
interface SheetRow { number: number; cells: Map<string, Cell> }
export interface MentionSheet { number: number; rows: SheetRow[]; date1904: boolean }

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
  if (bytes.length < 22 || new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) !== 0x04034b50) {
    throw new Brand24ReportError('Download the Brand24 Mentions Excel report (.xlsx).')
  }
  let size = 0
  const names = new Set<string>()
  const members = unzipSync(bytes, { filter({ name, originalSize, size: storedSize, compression }) {
    size += compression === 0 ? storedSize : originalSize
    if (size > MAX_EXPANDED_BYTES || names.size >= MAX_MEMBERS) {
      throw new Brand24ReportError('The workbook is too large. Export a shorter date range from Brand24.')
    }
    if (names.has(name) || !/^(?:\[Content_Types\]\.xml|[A-Za-z0-9_./-]+\.(?:xml|rels))$/.test(name) || name.split('/').includes('..')) {
      throw new Brand24ReportError('Use the original Brand24 Excel report. The workbook contains an unsupported file.')
    }
    names.add(name)
    return true
  } })
  const parts = new Map<string, string>()
  for (const name of names) {
    const text = decoder.decode(members[name])
    if (/macroEnabled|vbaProject|externalLink|oleObject/i.test(name)
      || /<Relationship\b[^>]*\bType=["'][^"']*\/(?:externalLink|oleObject|package|vbaProject)["']/i.test(text)) {
      throw new Brand24ReportError('Use the original Brand24 Excel report without embedded workbooks or macros.')
    }
    try {
      for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
        const url = match[0].replace(/&amp;|&#38;|&#x26;/gi, '&')
        assertNoCredentials(url)
      }
    } catch (error) {
      if (error instanceof CredentialError) throw new Brand24ReportError('The workbook contains a credential in a link. Remove that link and upload the report again.')
      throw error
    }
    parts.set(name, text)
  }
  return (name: string) => {
    const text = parts.get(name)
    return text === undefined ? undefined : parseXml(text)
  }
}

export function* readMentionSheets(bytes: Uint8Array): Generator<MentionSheet> {
  const part = openWorkbook(bytes)
  const workbook = part('xl/workbook.xml')
  if (!workbook || workbook.local !== 'workbook') throw new Brand24ReportError('Use the Brand24 Mentions Excel report (.xlsx).')
  const refs = relationships(part('xl/_rels/workbook.xml.rels'))
  const strings = children(part('xl/sharedStrings.xml'), 'si').map(richText)
  const date1904 = ['1', 'true'].includes(child(workbook, 'workbookPr')?.attrs.date1904 ?? '')
  const sheets = children(child(workbook, 'sheets'), 'sheet')
  for (const [index, sheet] of sheets.entries()) {
    const ref = refs.get(relationshipId(sheet) ?? '')
    const target = ref?.Target?.replace(/^\/?xl\//, '') ?? ''
    if (ref?.TargetMode !== 'External' && ref?.Type?.endsWith('/chartsheet') && /^chartsheets\/[\w.-]+\.xml$/.test(target)) {
      yield { number: index + 1, rows: [], date1904 }
      continue
    }
    if (ref?.TargetMode === 'External' || !/^worksheets\/[\w.-]+\.xml$/.test(target)) throw new Brand24ReportError('The workbook has an invalid worksheet reference.')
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
    const hyperlinks = children(child(page, 'hyperlinks'), 'hyperlink')
    if (hyperlinks.length) {
      const links = relationships(part(`xl/worksheets/_rels/${target.split('/').at(-1)}.rels`))
      const byNumber = new Map(rows.map(row => [row.number, row.cells]))
      for (const link of hyperlinks) {
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(link.attrs.ref ?? '')
        const relation = links.get(relationshipId(link) ?? '')
        if (!ref || relation?.TargetMode !== 'External' || !relation.Type?.endsWith('/hyperlink') || !relation.Target) continue
        const cells = byNumber.get(Number(ref[2]))
        if (cells) cells.set(ref[1]!, { value: '', numeric: false, ...cells.get(ref[1]!), link: relation.Target })
      }
    }
    yield { number: index + 1, rows, date1904 }
  }
}

export function checkMentionLimit(rows: number) {
  if (rows > MAX_ROWS) throw new Brand24ReportError(`This report has more than ${MAX_ROWS.toLocaleString('en-US')} mention rows. Export a shorter date range from Brand24.`)
}
