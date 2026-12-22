import type { StumpEnv } from '../env.ts'
import { runtimeBindings, type Bindings } from '../../auth.server'
import { readCapped } from '../http/body.ts'
import { openSignedRequest } from '../lib/meta/index.ts'
import { releaseAccount } from './connect.ts'
import { META_DEAUTHORIZE_PATH, META_DELETION_PATH, metaAppKeys } from './meta-app.ts'
import { digest } from './seal.ts'

// What Meta itself asks of an app: when a person removes the app, or asks Meta
// to have their data deleted, Meta posts a request signed with the app secret.
// Everything their sign-in opened is disconnected and its tokens dropped, and a
// deletion answers with a code whose page says what was done
// (https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback).

const HEADERS = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' }
const BODY_BYTES = 16 * 1024

type Kind = 'data_deletion' | 'deauthorize'
interface RequestRow { code: string; kind: Kind; accounts: number; at: number }

export const isMetaRequest = (path: string) => path === META_DELETION_PATH || path === META_DEAUTHORIZE_PATH

export async function metaRequestResponse(request: Request, original: Bindings, url: URL): Promise<Response> {
  const env: StumpEnv = runtimeBindings(original), deletion = url.pathname === META_DELETION_PATH
  if (request.method === 'GET' && deletion) return statusPage(env, url.searchParams.get('code'))
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { ...HEADERS, allow: deletion ? 'GET, POST' : 'POST' } })
  const body = await readCapped(request, BODY_BYTES), keys = await metaAppKeys(env.DB, env)
  const signed = body ? new URLSearchParams(new TextDecoder().decode(body)).get('signed_request') : null
  const userId = signed && keys ? await openSignedRequest(signed, keys.clientSecret) : null
  if (!signed || !userId) return Response.json({ code: 'invalid_signed_request' }, { status: 400, headers: HEADERS })
  const { code } = await forget(env, deletion ? 'data_deletion' : 'deauthorize', signed, userId, Date.now())
  return deletion ? Response.json({ url: `${env.AUTH_ORIGIN}${META_DELETION_PATH}?code=${code}`, confirmation_code: code }, { headers: HEADERS }) : new Response(null, { status: 204, headers: HEADERS })
}

/** Drops everything one person's sign-in opened. Meta sends a request again when it got no answer: the same one keeps its first code. */
async function forget(env: StumpEnv, kind: Kind, signed: string, userId: string, now: number): Promise<{ code: string }> {
  const db = env.DB, requestHash = await digest(`meta-request:${kind}:${signed}`), userHash = await digest(`meta-user:${userId}`)
  const holders = (await db.prepare('SELECT account_id FROM stump_meta_grants WHERE user_hash=?').bind(userHash).all<{ account_id: string }>()).results.map(row => row.account_id)
  const accounts = holders.filter(holder => !holder.startsWith('connection:')), choices = holders.filter(holder => holder.startsWith('connection:')).map(holder => holder.slice('connection:'.length))
  for (const id of accounts) {
    await releaseAccount({ db, person: null, agent: null, now: () => now }, { id }, kind === 'deauthorize' ? 'app removed at Meta' : 'data deletion asked for at Meta')
    await db.prepare("UPDATE stump_accounts SET credentials=NULL,network_user_id=NULL,follower_count=NULL,state_reason=? WHERE id=? AND state='disconnected'")
      .bind(kind === 'deauthorize' ? 'The person who connected it removed Stump at Meta.' : 'The person who connected it asked Meta for their data to be deleted.', id).run()
  }
  const code = crypto.randomUUID().replaceAll('-', '')
  await db.batch([
    ...choices.map(id => db.prepare("UPDATE stump_connections SET pending='',expires_at=0 WHERE id=? AND completed_at IS NULL").bind(id)),
    db.prepare('DELETE FROM stump_meta_grants WHERE user_hash=?').bind(userHash),
    db.prepare('INSERT INTO stump_meta_requests(code,kind,request_hash,accounts,at) VALUES(?,?,?,?,?) ON CONFLICT(request_hash) DO NOTHING').bind(code, kind, requestHash, accounts.length, now),
  ])
  return (await db.prepare('SELECT code FROM stump_meta_requests WHERE request_hash=?').bind(requestHash).first<{ code: string }>())!
}

async function statusPage(env: StumpEnv, code: string | null): Promise<Response> {
  const row = code && /^[a-f0-9]{32}$/.test(code) ? await env.DB.prepare("SELECT code,kind,accounts,at FROM stump_meta_requests WHERE code=? AND kind='data_deletion'").bind(code).first<RequestRow>() : null
  const words = row
    ? `Done on ${new Date(row.at).toISOString().slice(0, 10)}. The sign-in from Facebook was removed with its access keys${row.accounts ? `, and ${row.accounts} connected ${row.accounts === 1 ? 'account was' : 'accounts were'} disconnected` : '; no account was connected through it'}. Posts already on Facebook and Instagram stay there until the Page or account deletes them.`
    : 'To have your data deleted, remove this app in your Facebook settings under Apps and websites and choose to have its data deleted. Facebook then gives you a code to follow the request here. You can also ask the company that runs this site.'
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Data deletion</title><main><h1>Data deletion</h1><p>${words}</p>${row ? `<p>Code ${row.code}</p>` : ''}</main></html>`
  return new Response(html, { status: code && !row ? 404 : 200, headers: { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" } })
}
