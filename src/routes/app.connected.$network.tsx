import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { HydrationUnit } from '../base/hydration/unit'
import { shownHandle } from '../stump/accounts/handle.ts'
import { explain, runAction } from '../stump/ui/api.ts'
import { networkWord } from '../stump/ui/kit.tsx'

export const Route = createFileRoute('/app/connected/$network')({ component: Connected })

interface Page { page_id: string; handle: string; name: string | null }
interface Outcome { ok: boolean; account_id?: string; code?: string; message?: unknown; reason?: unknown; owner?: { name?: string }; handle?: string; expected?: string; connected_as?: string; may_name_handle?: boolean; pages?: Page[] }
interface Listed { items: Array<{ id: string; network: string; handle: string }>; connection?: { outcome: Outcome | null } }
type Result = { ok: true; handle: string } | { ok: false; text: string } | { ok: null } | { ok: 'choose'; connection: string; pages: Page[] }

const WORDS: Record<string, string> = {
  consent_not_yours: 'Someone else started this connection. Start your own from Accounts.',
  consent_used: 'This connection was already finished.',
  consent_expired: 'The connection took too long. Start it again from Accounts.',
  consent_declined: 'The network says access was not allowed.',
  network_mismatch: 'This answer belongs to a different network. Start again from Accounts.',
  not_found: 'Stump has no connection waiting for this answer. Start again from Accounts.',
}

/** The network's own words, or who already owns the account, before the generic explanation. */
function reason(outcome: Outcome): string {
  if (outcome.code === 'account_owned' && outcome.owner?.name) return `That account is already connected in Stump, owned by ${outcome.owner.name}.`
  if (outcome.code === 'different_account') return `You signed in as ${outcome.handle}, and this account is ${outcome.expected}. Nothing changed. ${outcome.connected_as ? 'Stump already has the account you signed in to.'
    : `Sign in to the network as ${outcome.expected} and reconnect again.${outcome.may_name_handle ? ' If it is the same account under a new name, enter that name in Accounts first.' : ` To post as ${outcome.handle} too, connect it in Accounts as an account of its own.`}`}`
  if (typeof outcome.message === 'string') return outcome.message
  if (outcome.code === 'conflict' && typeof outcome.reason === 'string') return outcome.reason
  return WORDS[outcome.code ?? ''] ?? `Refused: ${(outcome.code ?? 'unknown').replace(/_/g, ' ')}.`
}

/**
 * Where the server sends the person once it has finished a connection from the
 * network's consent screen (src/stump/accounts/callback.ts). This page shows
 * what happened, and asks which Page or account to connect when a Facebook
 * sign-in opened several.
 */
function Connected() {
  const { network } = Route.useParams()
  const [result, setResult] = useState<Result | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const connection = query.get('connection'), refused = query.get('refused')
    if (refused) { setResult({ ok: false, text: reason({ ok: false, code: refused }) }); return }
    if (!connection) { setResult({ ok: null }); return }
    runAction<Listed>('stump.accounts.connect', { action: 'list', connection_id: connection })
      .then(listed => {
        const outcome = listed.connection?.outcome
        if (outcome?.code === 'choose_page' && outcome.pages?.length) { setResult({ ok: 'choose', connection, pages: outcome.pages }); return }
        const account = outcome?.ok ? listed.items.find(item => item.id === outcome.account_id) : undefined
        setResult(account ? { ok: true, handle: shownHandle(account) } : { ok: false, text: outcome ? reason(outcome) : WORDS.not_found! })
      })
      .catch(error => setResult({ ok: false, text: explain(error) }))
  }, [])
  function choose(connection: string, page: Page) {
    setBusy(true)
    runAction<{ account: { network: string; handle: string } }>('stump.accounts.connect', { action: 'complete', connection_id: connection, page_id: page.page_id, idempotency_key: crypto.randomUUID() })
      .then(done => setResult({ ok: true, handle: shownHandle(done.account) }))
      .catch(error => setResult({ ok: false, text: explain(error) }))
      .finally(() => setBusy(false))
  }
  const name = networkWord(network)
  if (result?.ok === 'choose') return <HydrationUnit>
    <section className="st-page" aria-labelledby="connected-title">
      <h1 id="connected-title">Which {name} account?</h1>
      <p className="st-lead">Your sign-in opened several. Stump connects the one you choose and keeps no access to the others.</p>
      <ul className="st-list st-box">{result.pages.map(page => <li className="st-row" key={page.page_id}>
        <div className="st-row-main">
          <div className="st-name">{shownHandle({ network, handle: page.handle })}</div>
          {page.name && page.name !== page.handle ? <div className="st-meta">{page.name}</div> : null}
        </div>
        <button className="st-button" type="button" disabled={busy} aria-label={`Connect ${page.name ?? page.handle}`} onClick={() => choose(result.connection, page)}>Connect</button>
      </li>)}</ul>
    </section>
  </HydrationUnit>
  const title = !result ? `Connecting ${name}` : result.ok ? `${result.handle} is connected` : result.ok === null ? `Connect ${name}` : `${name} was not connected`
  const lead = !result ? 'Reading what the network answered.' : result.ok ? `Stump can now post to this ${name} account.`
    : result.ok === null ? 'Start a connection from Accounts.' : result.text
  return <HydrationUnit>
    <section className="st-page" aria-labelledby="connected-title">
      <h1 id="connected-title">{title}</h1>
      <p className="st-lead">{lead}</p>
      <p><a className="st-button primary" href="/app/settings/accounts">Back to accounts</a></p>
    </section>
  </HydrationUnit>
}
