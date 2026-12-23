const decode = (value: string) => value.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (_, code: string) => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  if (named[code.toLowerCase()]) return named[code.toLowerCase()]!
  const point = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
  return Number.isFinite(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : ''
})
const lower = (value: string) => value.replace(/[A-Z]+/g, letters => letters.toLowerCase())

/**
 * Each span from an opening to its first close, in one pass. A single pattern looks for the close again from every
 * opening, so a page of openings that never close would take minutes. Here a close that is missing once is not looked for again.
 */
function* spans(html: string, opening: RegExp, closeOf: (match: RegExpExecArray) => string) {
  const text = lower(html), missing = new Set<string>()
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    const close = closeOf(match)
    if (missing.has(close)) continue
    const at = text.indexOf(close, opening.lastIndex)
    if (at < 0) { missing.add(close); continue }
    opening.lastIndex = at + close.length
    yield { start: match.index, end: opening.lastIndex }
  }
}
function without(html: string, opening: RegExp, closeOf: (match: RegExpExecArray) => string) {
  let out = '', at = 0
  for (const span of spans(html, opening, closeOf)) { out += html.slice(at, span.start) + ' '; at = span.end }
  return out + html.slice(at)
}
const element = (html: string, opening: RegExp, close: string) => {
  const { value } = spans(html, opening, () => close).next()
  return value ? html.slice(value.start, value.end) : undefined
}

/** Readable text without scripts, styles or markup. Whole-page reads include every article in the main content. */
export function pageText(html: string, wholePage = false): { title: string | null; text: string } {
  const title = element(html, /<title[^<>]*>/gi, '</title>')?.replace(/^<title[^<>]*>|<\/title>$/gi, '')
  const content = wholePage ? without(html, /<!--|<head[\s>]/gi, ([open]) => open === '<!--' ? '-->' : '</head>') : html
  const main = element(content, /<main[\s>]/gi, '</main>')
  const body = wholePage ? main ?? content : element(content, /<article[\s>]/gi, '</article>') ?? main ?? content
  const blocks = without(body, /<(script|style|noscript|svg|nav|footer|header)[\s>]/gi, match => `</${lower(match[1]!)}>`)
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, '\n')
  const text = decode(without(blocks, /<[^>]/g, () => '>'))
    .replace(/[ \t\f\v\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { title: title ? decode(title).replace(/\s+/g, ' ').trim() : null, text }
}
