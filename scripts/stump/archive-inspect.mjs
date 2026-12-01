// Read the entire archive through the same integrity verifier as
// restore. Report only the inventory and the record-content fingerprint.
import { fileRecords } from '@runeditrun/rer/modules/portability/files'

export async function inspectArchive(path) {
  let manifest, closing
  for await (const record of fileRecords(path)) {
    if (record.kind === 'manifest') manifest = record
    if (record.kind === 'closing') closing = record
  }
  return {
    format: manifest.format,
    version: manifest.version,
    exportedAt: manifest.exportedAt,
    contentHash: closing.contentHash,
    tables: Object.fromEntries(manifest.tables.map(({ name, count }) => [name, count])),
    objects: manifest.objects.length,
    payloads: manifest.payloads.length,
    excludedTables: manifest.excludedTables,
    excludedColumns: manifest.excludedColumns,
    requiredConfiguration: manifest.requiredConfiguration,
    migrations: manifest.migrations ?? [],
  }
}

async function main([path, second, ...extra]) {
  if (!path || extra.length) {
    console.error('Usage: node scripts/stump/archive-inspect.mjs ARCHIVE [RESTORED_ARCHIVE]')
    process.exitCode = 2
    return
  }
  try {
    const first = await inspectArchive(path)
    if (!second) {
      console.log(JSON.stringify(first, null, 2))
      return
    }
    const restored = await inspectArchive(second)
    const same = first.contentHash === restored.contentHash
    console.log(same ? 'Archive record and object contents match.' : 'Archive record or object contents differ.')
    if (!same) {
      for (const name of new Set([...Object.keys(first.tables), ...Object.keys(restored.tables)])) {
        if (first.tables[name] !== restored.tables[name]) {
          console.log(`${name}: ${first.tables[name] ?? 'absent'} → ${restored.tables[name] ?? 'absent'}`)
        }
      }
      process.exitCode = 1
    }
  } catch {
    console.error('Archive could not be opened or failed integrity verification.')
    process.exitCode = 1
  }
}

if (process.argv[1] === import.meta.filename) await main(process.argv.slice(2))
