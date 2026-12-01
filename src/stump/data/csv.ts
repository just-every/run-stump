/** Preserve text that a spreadsheet could otherwise interpret as a formula. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return String(value)
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  const formula = /^[=+\-@\t\r\n＝＋－＠]/.test(text)
  if (formula) text = `'${text}`
  return formula || /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
