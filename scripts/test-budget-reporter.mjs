import { readFileSync } from 'node:fs';

export default async function* checkTestBudget(events) {
 const { count: expected, cap } = JSON.parse(readFileSync(new URL('../test-budget.json', import.meta.url), 'utf8'));
 if (!Number.isSafeInteger(expected) || expected < 0 || !Number.isSafeInteger(cap) || cap < 1) {
  throw Error('test-budget.json requires a nonnegative count and a positive cap');
 }

 for await (const { type, data } of events) {
  if (type !== 'test:summary' || data.file) continue;
  const count = data.counts.tests;
  yield `Stump test budget: ${count}/${cap} tests\n`;
  if (count > cap) {
   process.exitCode = 1;
   yield `The suite exceeds its cap by ${count - cap} tests.\n`;
  } else if (count !== expected) {
   process.exitCode = 1;
   yield `Update the recorded count in test-budget.json from ${expected} to ${count}.\n`;
  }
 }
}
