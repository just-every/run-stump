/** A rules page served as JSON, such as an instance's /api/v1/instance/rules, read as numbered plain text. */
type Json = unknown
const isRecord = (value: Json): value is Record<string, Json> => typeof value === 'object' && value !== null && !Array.isArray(value)
const clean = (value: Json) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''

function ruleList(value: Json): Json[] | null {
  if (Array.isArray(value)) return value
  if (isRecord(value)) for (const key of ['rules', 'configuration', 'data']) {
    const found = ruleList(value[key])
    if (found) return found
  }
  return null
}

export function jsonRuleText(raw: string): string | null {
  let parsed: Json
  try { parsed = JSON.parse(raw) } catch { return null }
  const list = ruleList(parsed)
  if (!list) return isRecord(parsed) ? JSON.stringify(parsed, null, 1) : null
  const lines = list.flatMap((rule, index) => {
    const text = clean(isRecord(rule) ? rule.text ?? rule.rule ?? rule.title : rule)
    const hint = isRecord(rule) ? clean(rule.hint ?? rule.description) : ''
    return text ? [`${index + 1}. ${text}`, ...(hint ? [`   ${hint}`] : [])] : []
  })
  return lines.length ? lines.join('\n') : null
}
