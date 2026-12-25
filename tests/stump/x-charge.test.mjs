import assert from 'node:assert/strict'
import { test } from 'node:test'
import { X_DEFAULT_PRICES as prices, quoteXPost, quoteXRead, quoteXThread, sumCharges } from '../../src/stump/lib/x/charge.ts'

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
