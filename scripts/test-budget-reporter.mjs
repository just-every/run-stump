import { readFileSync } from 'node:fs';

/** Says how large the suite is. A suite over its cap is a reason to tidy up, never a reason to fail. */
export default async function* reportTestBudget(events) {
 const { cap } = JSON.parse(readFileSync(new URL('../test-budget.json', import.meta.url), 'utf8'));
 let count;
 for await (const { type, data } of events) {
  if (type === 'test:summary' && !data.file) count = data.counts.tests;
 }
 yield `Stump test budget: ${count}/${cap} tests\n`;
 if (count > cap) yield `Warning: the suite is ${count - cap} tests over its cap. Remove tests nobody would miss.\n`;
}
