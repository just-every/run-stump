// At 2^33 adjacent millionths can map to the same JSON number.
export const MICRO_LIMIT = 2 ** 33 * 1_000_000

// Use decimal digits, including for typed prices. Number(text) can hide a
// fraction of a millionth, and even 0.000249 * 1e6 is not an integer.
export function decimalMicros(text: string): number | null {
  const parts = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text)
  if (!parts) return null
  const [, sign, whole, fraction = '', exponent = '0'] = parts
  if (!whole && !fraction) return null
  const digits = (whole + fraction).replace(/^0+/, '')
  if (!digits) return 0
  // Shift the decimal point to millionths. Only trailing zeros may fall
  // beyond it. Bound expansion before padding even for a large exponent.
  const length = digits.length + 6 - fraction.length + Number(exponent)
  const significant = digits.replace(/0+$/, '')
  if (sign === '-' || length < significant.length || length > String(Number.MAX_SAFE_INTEGER).length) return null
  const micro = Number(significant.padEnd(length, '0'))
  return Number.isSafeInteger(micro) && micro < MICRO_LIMIT ? micro : null
}

export function toMicro(usd: number): number | null {
  return Number.isFinite(usd) ? decimalMicros(String(usd)) : null
}

// JSON.parse can round an invalid decimal to an apparently valid amount.
// Check the original token as well as its canonical number. Return null for
// an invalid field so schema validation still identifies the offending path.
export function exactAmount(value: unknown, context?: { source?: string }) {
  if (typeof value !== 'number') return value
  const micro = toMicro(value)
  return context?.source && micro !== null && decimalMicros(context.source) === micro ? value : null
}
