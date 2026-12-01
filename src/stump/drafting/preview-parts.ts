import { countText } from '../lib/text/index.ts'
import { counted } from './check.ts'

export function previewParts(network: unknown, text: unknown, parts: unknown) {
  const texts: string[] = Array.isArray(parts) && parts.length ? parts : [String(text ?? '')]
  return texts.map((part, index) => ({
    network,
    part: texts.length > 1 ? index + 1 : null,
    text: part,
    count: counted(network) ? countText({ network }, part) : null,
  }))
}
