import type { SeedDemo } from '../../modules/demo/index.mjs'
import type { Bindings } from '../../auth.server'
import { seedCompany } from './company.ts'
import { seedPublishing } from './publishing.ts'
import { seedCommunity } from './community.ts'
import { seedListening } from './listening.ts'
import { COMPANY, type Sample } from './types.ts'

/** The shared demo wrapper calls this after the isolated copy has claimed its owner. */
export const seedStumpDemo: SeedDemo<Bindings> = async ({ DB: db }, { ownerEmail, now }) => {
  const operator = await db.prepare("SELECT id, email FROM oa_operators WHERE email=? AND role='owner' AND status='active'")
    .bind(ownerEmail).first<{ id: string; email: string }>()
  if (!operator) throw new Error('Stump demo needs its active owner before seeding')

  const statements: D1PreparedStatement[] = []
  const timestamp = now.getTime()
  const sample: Sample = {
    owner: operator.id,
    now: timestamp,
    stamp: { created_by: operator.id, created_at: timestamp, updated_at: timestamp },
    // The columns and conflict keys below come solely from the sample's native
    // rows. Stable keys let two initializers converge on the same data.
    add(table, row, key = ['id']) {
      const columns = Object.keys(row)
      statements.push(db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
        ON CONFLICT (${key.join(', ')}) DO NOTHING`).bind(...Object.values(row)))
    },
  }

  statements.push(db.prepare("UPDATE stump_drafting_settings SET company_names=?,updated_by=?,updated_at=? WHERE id=1 AND company_names='[]'")
    .bind(JSON.stringify([COMPANY]), sample.owner, timestamp))
  await seedCompany(sample, operator.email)
  seedPublishing(sample)
  seedCommunity(sample)
  seedListening(sample)
  sample.add('oa_first_run', { singleton: 1, completed_by: sample.owner, completed_at: timestamp }, ['singleton'])
  await db.batch(statements)
}
