import { parseCsv } from './csv.ts'
import { ImportInputError, type ImportRow, type RejectedRow } from './types.ts'

// Hootsuite Inbox export definitions: https://help.hootsuite.com/s/article/export-inbox-data
export const HOOTSUITE_HISTORY_KINDS = ['contact', 'conversation', 'message'] as const
export type HootsuiteHistoryKind = typeof HOOTSUITE_HISTORY_KINDS[number]
export type HootsuiteInboxKind = HootsuiteHistoryKind | 'user'
export type HootsuiteFields = [string, string][]

const headers: Record<HootsuiteInboxKind, readonly string[]> = {
  contact: ['Contact Profile ID', 'Medium', 'Primary Identifier', 'Number of Conversations'],
  conversation: ['Conversation ID', 'Contact Profile ID', 'Medium', 'Current Status'],
  message: ['Message ID', 'Conversation ID', 'Medium', 'Direction'],
  user: ['User ID', 'User Name', 'User Email Address', 'User Reference'],
}

export const HOOTSUITE_USER_OMISSION =
  'The Inbox Users export reports agent activity. It does not establish current membership, sign-in identity or permissions in Stump.'

export function parseHootsuiteInboxCsv(input: string, kind: HootsuiteInboxKind, maxRows: number) {
  const { header, rows: inputRows } = parseCsv(input, maxRows)
  const normalized = header.map(label => label.toLowerCase())
  const required = headers[kind]
  if (!required.every(label => normalized.includes(label.toLowerCase()))) {
    throw new ImportInputError('csv_missing_column', `Choose the Hootsuite Inbox ${kind} report with ${required.join(', ')}.`)
  }
  if (normalized.some(label => !label) || new Set(normalized).size !== header.length) {
    throw new ImportInputError('bad_format', 'Each report column needs a distinct, nonblank heading.')
  }

  const rowId = normalized.indexOf(required[0]!.toLowerCase())
  const content = normalized.indexOf('content')
  const medium = normalized.indexOf('medium')
  const hidden = normalized.indexOf('hidden at')
  const deleted = normalized.indexOf('deleted at')
  const messageType = normalized.indexOf('message type')
  const rows: ImportRow[] = [], rejected: RejectedRow[] = [], omissions: string[] = []
  const seen = new Set<string>()
  for (const { line, cells } of inputRows) {
    const id = cells[rowId]?.trim() ?? ''
    const reason = cells.length !== header.length ? 'The row has a different number of columns than the header.'
      : !/^[a-z\d][a-z\d_.:-]{0,127}$/iu.test(id) ? `${required[0]} is missing or invalid.`
        : seen.has(id) ? `Duplicate ID ${id}. The first valid row was kept.`
          : kind === 'user' ? `User ID ${id}. ${HOOTSUITE_USER_OMISSION}` : null
    if (reason) {
      rejected.push({ id: `on line ${line}`, kind, line, reason, reasons: [reason] })
      continue
    }
    seen.add(id)

    const notes: string[] = []
    const withheld = kind === 'message' && Boolean(cells[hidden]?.trim() || cells[deleted]?.trim())
    if (kind === 'message') {
      if (withheld) notes.push('Message body withheld because the source marks the message hidden or deleted.')
      else if (!cells[content]?.length) {
        notes.push(cells[medium]?.toLowerCase().includes('linkedin')
          ? 'Hootsuite does not export LinkedIn message bodies.'
          : 'The export supplied no message body.')
      }
      if (/^(?:attachment|image|video|audio|file)$/iu.test(cells[messageType]?.trim() ?? '')) {
        notes.push('The CSV includes no attachment file. URLs are kept as text.')
      }
    }
    omissions.push(...notes.map(note => `Line ${line}, ${id}. ${note}`))
    const fields: HootsuiteFields = header.flatMap((label, index) => withheld && index === content ? [] : [[label, cells[index]!]])
    rows.push({ kind, sourceId: id, line, payload: { fields, notes } })
  }
  return { rows, rejected, omissions }
}
