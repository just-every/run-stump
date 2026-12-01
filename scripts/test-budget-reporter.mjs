import { readFileSync } from 'node:fs';

export default async function* checkTestBudget(events) {
 const { count: expected, cap } = JSON.parse(readFileSync(new URL('../test-budget.json', import.meta.url), 'utf8'));
 if (!Number.isSafeInteger(cap) || cap < 1 || cap > 200) {
  throw Error('test-budget.json requires a cap between 1 and the fleet limit of 200');
 }
 if (!Number.isSafeInteger(expected) || expected < 0) {
  throw Error('test-budget.json requires a nonnegative count');
 }

 let count;
 for await (const { type, data } of events) {
  if (type === 'test:summary' && !data.file) count = data.counts.tests;
 }
 if (!Number.isSafeInteger(count) || count < 0) {
  throw Error('The Node test runner did not report an aggregate test count');
 }

 yield `Stump test budget: ${count}/${cap} tests\n`;
 if (count > cap) {
  process.exitCode = 1;
  yield `The suite exceeds its cap by ${count - cap} tests.\n`;
 } else if (count !== expected) {
  process.exitCode = 1;
  yield `Update the recorded count in test-budget.json from ${expected} to ${count}.\n`;
 }
}
