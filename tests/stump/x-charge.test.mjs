import assert from 'node:assert/strict'
import { test } from 'node:test'
import { X_DEFAULT_PRICES as prices, quoteXPost, quoteXRead, quoteXThread, sumCharges, validateXPriceTable } from '../../src/stump/lib/x/charge.ts'
import { usd } from '../../src/stump/ui/usd.ts'

test('X prices retain exact decimal amounts from typed and numeric input', () => {
  for (const [input, read] of [
    [0, 0], [' .0050000 ', 0.005], ['15e-3', 0.015], ['+1.000001', 1.000001],
    [0.000249, 0.000249], [4500000000.000006, 4500000000.000006], [8589934591.999999, 8589934591.999999],
  ]) {
    assert.deepEqual(validateXPriceTable({ ...prices, read: input }), { ok: true, table: { ...prices, read } })
  }
  for (const value of [0.0050001, 0.0050000000001, 8589934592, 9007199254.74099, 0.1 + 0.2, 1e-7, -1, NaN, Infinity, 10000000000,
    '0.0050000000000000001', '1e-400', '9000000000.000001', '9007199254.740991']) {
    for (const field of Object.keys(prices)) {
      const checked = validateXPriceTable({ ...prices, [field]: value })
      assert.equal(checked.ok, false, String(value))
      assert.equal(checked.field, field)
    }
  }
})

test('X charges check integer counts, products, thread totals and combined quotes before returning USD', () => {
  const read = quoteXRead(10_000_000_000, prices)
  assert.deepEqual([read.units, read.usd_micro, read.usd], [10_000_000_000, 50_000_000_000_000, 50_000_000])
  assert.equal(quoteXRead(0, prices).usd, 0)
  assert.equal(quoteXRead(2, { ...prices, owned_read: 0.000249 }, true).usd_micro, 498)
  const thread = quoteXThread(['Plain', 'https://example.com'], prices)
  assert.deepEqual(thread.quotes.map(q => q.usd), [0.015, 0.2])
  assert.deepEqual([thread.usd_micro, thread.usd], [215000, 0.215])
  assert.deepEqual(sumCharges([...thread.quotes, quoteXRead(1, prices)]), { usd_micro: 220000, usd: 0.22 })

  for (const count of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => quoteXRead(count, { ...prices, read: 0 }), RangeError)
  }
  for (const price of [0.0050000000001, 10000000000]) {
    assert.throws(() => quoteXPost('Plain', { ...prices, post: price }), RangeError)
    assert.throws(() => quoteXRead(1, { ...prices, read: price }), RangeError)
  }
  assert.throws(() => quoteXRead(10_000_000_000, { ...prices, read: 1000 }), RangeError)
  assert.throws(() => sumCharges([{ ...read, usd_micro: read.usd_micro + 1 }]), RangeError)
  // The first doubled price is exactly 2^33. Even a round-trippable
  // total at that boundary cannot distinguish adjacent millionths.
  for (const price of [4294967296, 4500000000.000006, 5000000000]) {
    const large = { ...prices, read: price, post: price }
    const one = quoteXRead(1, large)
    assert.equal(one.usd, price)
    assert.throws(() => quoteXRead(2, large), RangeError)
    assert.throws(() => quoteXThread(['One', 'Two'], large), RangeError)
    assert.throws(() => sumCharges([one, one]), RangeError)
  }
})

test('ledger and inbox charges show cents and all significant millionths', () => {
  for (const [value, label] of [
    [0, '$0.00'], [1, '$1.00'], [0.2, '$0.20'], [0.005, '$0.005'], [0.015, '$0.015'],
    [0.000001, '$0.000001'], [0.000249, '$0.000249'], [0.005001, '$0.005001'], [4500000000.000016, '$4500000000.000016'],
  ]) assert.equal(usd(value), label)
})
