const decode = (value: string) => value.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (_, code: string) => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  if (named[code.toLowerCase()]) return named[code.toLowerCase()]!
  const point = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
  return Number.isFinite(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : ''
})
/** Readable text without scripts, styles or markup. Whole-page reads include every article in the main content. */
export function pageText(html: string, wholePage = false): { title: string | null; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  const content = wholePage ? html.replace(/<!--[\s\S]*?-->|<head[\s>][\s\S]*?<\/head>/gi, ' ') : html
  const main = /<main[\s>][\s\S]*?<\/main>/i.exec(content)?.[0]
  const body = wholePage ? main ?? content : /<article[\s>][\s\S]*?<\/article>/i.exec(content)?.[0] ?? main ?? content
  const text = decode(body.replace(/<(script|style|noscript|svg|nav|footer|header)[\s>][\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { title: title ? decode(title).replace(/\s+/g, ' ').trim() : null, text }
}
