import { useState } from 'react'
import { runAction } from '../ui/api.ts'
import { Outcome, useLoaded, useRun, when } from '../ui/kit.tsx'
import { deviceZone, instantIn, nextHour, zoneName } from '../ui/zones.ts'

interface Link {
  id: string
  revision: number
  expires_at: string
  allow_comments: boolean
  status: 'active' | 'expired' | 'revoked'
}

interface ReviewHistory {
  id: string
  revision: number
  at: string
  reason: 'preview_opened' | 'outside_comment'
  reviewer_name: string | null
  comment: string | null
}

interface ReviewLinksView {
  links: Link[]
  history: ReviewHistory[]
  openings: number
  openings_shown: number
  can_manage: boolean
}

export function ReviewLinks({ itemId, revision }: { itemId: string; revision: number }) {
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="st-quiet-link">Review links</summary>
    {open ? <ReviewPanel itemId={itemId} revision={revision} /> : null}
  </details>
}

function ReviewPanel({ itemId, revision }: { itemId: string; revision: number }) {
  const { data, error, refresh } = useLoaded(() => runAction<ReviewLinksView>('stump.drafts.share', { action: 'list', item_id: itemId }))
  const { busy, message, run } = useRun()
  const [zone] = useState(deviceZone)
  const [expiry, setExpiry] = useState(() => nextHour(zone, Date.now() + 23 * 3_600_000))
  const [comments, setComments] = useState(false)
  const [created, setCreated] = useState<(Link & { url: string }) | null>(null)
  const expiresAt = instantIn(expiry, zone)

  async function create() {
    const link = await run(() => runAction<Link & { url: string }>('stump.drafts.share', {
      action: 'create', item_id: itemId, revision, expires_at: new Date(expiresAt).toISOString(),
      allow_comments: comments, idempotency_key: crypto.randomUUID(),
    }))
    if (!link) return
    setCreated(link)
    await refresh()
  }

  async function revoke(link: Link) {
    const revoked = await run(() => runAction<Link>('stump.drafts.share', {
      action: 'revoke', item_id: itemId, link_id: link.id, idempotency_key: crypto.randomUUID(),
    }), () => 'Review link revoked.')
    if (!revoked) return
    if (created?.id === link.id) setCreated(null)
    await refresh()
  }

  return <>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {data?.can_manage ? <form className="st-form" onSubmit={event => { event.preventDefault(); void create() }}>
      <label className="st-field">Expires ({zoneName(zone)})
        <input type="datetime-local" required value={expiry} onChange={event => setExpiry(event.target.value)} />
      </label>
      <label><input type="checkbox" checked={comments} onChange={event => setComments(event.target.checked)} /> Allow comments</label>
      <div><button className="st-button outline" type="submit" disabled={busy || !(expiresAt > Date.now())}>Share revision {revision}</button></div>
    </form> : null}
    {created ? <div className="st-actions">
      <label className="st-field">Review link
        <input type="url" readOnly value={created.url} onFocus={event => event.currentTarget.select()} />
      </label>
      <button className="st-button outline" type="button" onClick={() => void run(() => navigator.clipboard.writeText(created.url), () => 'Review link copied.')}>Copy link</button>
    </div> : null}
    <Outcome message={message} />
    {data ? <>
      <ul className="st-list">{data.links.map(link => <li className="st-row" key={link.id}>
        <div className="st-row-main"><strong>Revision {link.revision}</strong><br /><span className="st-meta">
          {link.allow_comments ? 'Comments allowed' : 'View only'} · {link.status === 'active' ? `Expires ${when(link.expires_at)}` : link.status === 'revoked' ? 'Revoked' : 'Expired'}
        </span></div>
        {data.can_manage && link.status === 'active' ? <button className="st-button outline" type="button" disabled={busy} onClick={() => void revoke(link)}>Revoke link</button> : null}
      </li>)}</ul>
      {data.links.length ? <>
        <div className="st-actions">
          <h3>Review history</h3>
          <button className="st-button outline" type="button" onClick={() => void refresh()}>Refresh history</button>
        </div>
        {!data.history.length ? <p className="st-meta">No reviewer activity yet.</p> : null}
        {data.openings > data.openings_shown ? <p className="st-meta">Showing the latest {data.openings_shown} of {data.openings} openings, and every comment.</p> : null}
        <ul className="st-list">{[...data.history].reverse().map(event => <li className="st-row" key={event.id}>
          <div className="st-row-main st-review-comment">
            <strong>{event.reason === 'preview_opened' ? 'Preview opened' : `${event.reviewer_name} · Outside reviewer`}</strong>
            <div className="st-meta">Revision {event.revision} · <time dateTime={event.at}>{when(event.at)}</time></div>
            {event.comment ? <p>{event.comment}</p> : null}
          </div>
        </li>)}</ul>
      </> : null}
    </> : null}
  </>
}
