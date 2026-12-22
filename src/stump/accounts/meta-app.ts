import type { StumpEnv } from '../env.ts'
import { describeMetaApp, maskMetaAppId, type MetaAppKeys } from '../lib/meta/index.ts'
import { canOpen, seal, unseal } from './seal.ts'

// The company's own Meta app (STUMP-CONNECT-002). One app connects Facebook
// Pages and Instagram accounts, so its keys are kept once for both.

const PURPOSE = 'app:meta'
interface MetaAppRow { client_id: string; client_secret: string; updated_at: number }
/** The saved app. Keys sealed with an installation key that is gone read as not entered, as for every network (apps.ts). */
async function row(db: D1Database, env: StumpEnv): Promise<MetaAppRow | null> {
  const app = await db.prepare('SELECT client_id,client_secret,updated_at FROM stump_meta_app WHERE id=1').first<MetaAppRow>()
  return app && await canOpen(env, app.client_secret) ? app : null
}

export async function metaAppKeys(db: D1Database, env: StumpEnv): Promise<MetaAppKeys | null> {
  const app = await row(db, env)
  if (!app) return null
  const keys = await unseal<{ client_id: string; client_secret: string }>(env, PURPOSE, app.client_secret)
  return { clientId: keys.client_id, clientSecret: keys.client_secret }
}

export async function saveMetaKeys(db: D1Database, env: StumpEnv, keys: { client_id: string; client_secret: string }, personId: string, now: number) {
  const id = keys.client_id.trim(), sealed = await seal(env, PURPOSE, { client_id: id, client_secret: keys.client_secret.trim() })
  await db.prepare(`INSERT INTO stump_meta_app(id,client_id,client_secret,updated_by,updated_at) VALUES(1,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET client_id=excluded.client_id,client_secret=excluded.client_secret,updated_by=excluded.updated_by,updated_at=excluded.updated_at,revision=revision+1`)
    .bind(maskMetaAppId(id), sealed, personId, now).run()
}

export const metaAppSet = async (db: D1Database, env: StumpEnv) => await row(db, env) !== null

/** Where Meta tells Stump that a person removed the app or asked for their data to be deleted. */
export const META_DEAUTHORIZE_PATH = '/meta/deauthorize'
export const META_DELETION_PATH = '/meta/data-deletion'

/** The Meta app as setup shows it: one entry for both networks. */
export async function describeMeta(db: D1Database, env: StumpEnv) {
  const app = await row(db, env), at = (path: string) => `${env.AUTH_ORIGIN}${path}`
  const { title, ...rest } = describeMetaApp({ facebookCallback: at('/app/connected/facebook'), instagramCallback: at('/app/connected/instagram'),
    dataDeletionUrl: at(META_DELETION_PATH), deauthorizeUrl: at(META_DEAUTHORIZE_PATH) })
  return { network: 'facebook', networks: ['facebook', 'instagram'], name: title, state: app ? 'connected' as const : 'not_created' as const, ...rest,
    keys: app ? { client_id: app.client_id, client_secret: '••••••••', updated_at: new Date(app.updated_at).toISOString() } : null }
}
