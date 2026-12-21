/** Keep every recorded decimal, with at least two places for whole cents. */
export function usd(value: number): string {
  const text = String(value)
  if (text.includes('e')) return '$' + text
  const [dollars, fraction = ''] = text.split('.')
  return `$${dollars}.${fraction.padEnd(2, '0')}`
}
