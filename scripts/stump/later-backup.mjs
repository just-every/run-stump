// What `rer import --input OLDER --journal LATER` may restore. An erasure changes
// rows in place as well as deleting them, and the older backup has none of the
// stops and withdrawn approvals recorded since. When LATER holds an erasure or a
// stop that OLDER does not, nothing is restored and the refusal says which backup
// to use.
import { RerError } from '@runeditrun/rer/errors'
import { fileRecords } from '@runeditrun/rer/modules/portability/files'
import { tombstone } from '@runeditrun/rer/modules/portability/journal'
import { recordedStops } from './recorded-stops.mjs'

// The digests an erasure leaves (src/stump/data/tombstones.ts).
const ERASED = { stump_erased_authors: row => `${row.source}:${row.handle_hash}`, stump_erased_findings: row => row.key_hash }

/** An archive's manifest with the erasures and the stops it holds, or undefined for a file rer's own check refuses with its reason. */
async function read(path) {
  const erased = new Set(), stops = recordedStops()
  let manifest
  try {
    for await (const record of fileRecords(path)) {
      if (record.kind === 'manifest') manifest = record
      else for (const item of record.items ?? []) if (item.kind === 'row') {
        if (Object.hasOwn(ERASED, item.table)) erased.add(ERASED[item.table](item.row))
        stops.add(item.table, item.row)
      }
    }
  } catch { return undefined }
  return { ...manifest, erased, stops }
}

const refused = (code, why) => new RerError('restore_refused', `Restore refused (${code}): ${why} `
  + 'Restore the later backup alone: rer import --input with the file you gave as --journal. If you need the older one, follow "Restore a backup made before an erasure" in docs/data.md.', 4)

/** `portability` with that rule in front of its import, before anything is written. */
export function refusesOlderBackup(portability) {
  return { ...portability, async import(context) {
    if (context.journal) {
      const [older, later] = [await read(context.path), await read(context.journal)]
      if (older && later && older.sourceIdentity === later.sourceIdentity) {
        // The checkpoint every erasure leaves (src/stump/data/erase.ts). An installation restored from a
        // backup counts its own erasures, so the digests are compared as well.
        if (older.epoch < later.epoch && later.journal.includes(await tombstone(later.sourceIdentity, 'rer_portability_state', { id: 1 }))
          || [...later.erased].some(digest => !older.erased.has(digest))) {
          throw refused('erasure_epoch', 'someone was erased after the --input backup was made. That backup still holds them, and it lacks every stop and withdrawn approval since.')
        }
        // Of two files given the wrong way round, the --journal one knows stops that were lifted since.
        const since = Date.parse(later.exportedAt) < Date.parse(older.exportedAt) ? [] : later.stops.since(older.stops)
        if (since.length) throw refused('later_stops', `the later backup holds what the --input backup does not: ${since.join(', ')}. Restoring the older one would undo that.`)
      }
    }
    return portability.import(context)
  } }
}
