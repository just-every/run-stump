import { figureAmount, figureChange, figureName } from '../../imports/figure-words.ts'

interface Reading { values?: Record<string, number>; from_earlier_report?: string[] }


/** What a later report does to one post's saved figures: the ones it changes, then the ones it leaves out, which stay. */
export function FigureChanges({ before, after }: { before: Reading | null; after: Reading | null }) {
  const old = before?.values ?? {}, next = after?.values ?? {}, kept = after?.from_earlier_report ?? []
  const changed = [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(metric => old[metric] !== next[metric])
  return <>
    {changed.map(metric => <div key={metric}>{figureChange(metric, old[metric], next[metric])}</div>)}
    {!changed.length && !kept.length ? <div>No figure changes. This report has them all.</div> : null}
    {kept.length ? <div>Not in this report, so kept from an earlier one: {kept.map(metric => `${figureName(metric)} ${figureAmount(metric, next[metric]!)}`).join(' · ')}</div> : null}
  </>
}
