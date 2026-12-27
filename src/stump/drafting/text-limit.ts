// JSON Schema maxLength counts Unicode code points, independently of any network's counting rules.
export const DRAFT_TEXT_LIMIT = 25_000

export function draftLength(text: string) {
  let length = 0
  for (const _ of text) length++
  return length
}
