// The figures a file gives for posts another tool published. One rule for every
// source that brings them again later: Hootsuite, Sprout Social, Buffer and a posts file.
import { canonicalJson } from '../../modules/import-kit/src/provenance/identity.ts'

/** One report's figures. The named ones were in an earlier file and are missing from the latest. */
export interface Figures { values: Record<string, number>; from_earlier_report?: string[] }

/** A later file replaces the figures it holds, zeros and lower numbers included.
 * One it leaves blank or has no column for stays as saved and is named, since a
 * kept rate can sit beside newer counts. A file that changes no figure adds no
 * names: reviewing the applied file again must stay unchanged, also where an
 * older version merged Sprout's figures without naming them. */
export function laterFigures(saved: Figures | null | undefined, report: Record<string, number>): Figures | null {
  const values = { ...saved?.values, ...report }
  if (!Object.keys(values).length) return null
  const kept = Object.keys(saved?.values ?? {}).filter(name => !Object.hasOwn(report, name)).sort()
  const same = canonicalJson(values) === canonicalJson(saved?.values ?? {})
  return kept.length && !(same && !saved?.from_earlier_report) ? { values, from_earlier_report: kept } : { values }
}
