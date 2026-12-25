import { useState } from 'react'
import { ActionError, runAction } from '../ui/api.ts'
import { networkWord, Outcome, useLoaded, useRun } from '../ui/kit.tsx'
import { unconfirmedWords } from './unconfirmed.ts'

// On a post that did not simply go out: what happened, and the one or two
// things a person can press about it. The mail about the post links here.

interface Stopped { id: string; state: string; network: string | null; format: string; error: { code?: string; message?: string } | null; hold: { reason?: string; kind?: string } | null; updated_at: string }

const STOPPED = ['failed', 'partly_posted', 'uncertain', 'held', 'posting']
/** A Bluesky thread still marked as sending after this was cut off; until then it may simply be on its way. */
const CUT_OFF = 30 * 60_000
const key = () => crypto.randomUUID()

export function WhatNext({ itemId, state, may, onDone }: { itemId: string; state: string; may: boolean; onDone(): void }) {
  return STOPPED.includes(state) ? <Next key={`${itemId}-${state}`} itemId={itemId} may={may} onDone={onDone} /> : null
}

function Next({ itemId, may, onDone }: { itemId: string; may: boolean; onDone(): void }) {
  const { data: item, refresh } = useLoaded(() => runAction<Stopped>('stump.drafts.revise', { action: 'get', item_id: itemId }))
  const [address, setAddress] = useState(''), { busy, message, run } = useRun()
  if (!item) return null
  const cut = item.state === 'posting' && item.hold?.kind === 'bluesky_thread' && Date.now() - Date.parse(item.updated_at) > CUT_OFF
  if (item.state === 'posting' && !cut) return null
  const unsure = cut || item.state === 'uncertain'
  const network = networkWord(item.network) || 'the network', why = (item.state === 'held' ? item.hold?.reason : item.error?.message ?? item.hold?.reason) ?? null
  // The answer's own state decides the words: a press is not a post that went out.
  async function press(args: Record<string, unknown>, failed = 'It is still not out.') {
    const done = await run(async () => {
      try { return await runAction<{ item: { state: string } }>('stump.items.schedule', { item_id: itemId, ...args, idempotency_key: key() }) }
      catch (cause) {
        // Looking changed nothing, so this is an answer and not a refusal of the press.
        if (cause instanceof ActionError && cause.code === 'not_found_at_network') return null
        throw cause
      }
    }, answer => answer === null ? `${network} does not show this post now. It can still appear hours later, so look again later. ${item?.network === 'bluesky' ? 'If it stays away, write it again as a new post: this one stays unconfirmed.' : 'If it is missing tomorrow too, press It is not there, then pick a new time.'}`
      : answer.item.state === 'posted' ? 'Posted.' : failed)
    if (done) { onDone(); void refresh() }
  }
  const settle = (decision: 'posted' | 'not_posted') => press({ action: 'resolve', decision, ...(decision === 'posted' && address.trim() ? { url: address.trim() } : {}) }, decision === 'posted' ? 'Part of it is confirmed.' : 'Recorded. Pick a new time to send it again.')
  return <div className="st-form" role="group" aria-label="What happened and what to press">
    <p className="st-meta">{item.state === 'failed' ? `Recorded as not posted on ${network}.` : item.state === 'partly_posted' ? `Only the first part is out on ${network}.`
      : unsure ? `${unconfirmedWords(network, cut ? 'interrupted' : item.error?.code)} Stump does not send it again by itself.` : 'Held. It does not go out by itself.'}{why && !unsure ? ` ${why}` : ''}</p>
    {!may ? null : item.state === 'partly_posted' ? <div className="st-actions"><button className="st-button primary" type="button" disabled={busy} onClick={() => void press({ action: 'resume' })}>Post the rest</button></div>
      : unsure && item.network === 'bluesky' ? <div className="st-actions"><button className="st-button primary" type="button" disabled={busy} onClick={() => void settle('posted')}>Look for it on Bluesky</button></div>
        : unsure ? <>
          <label className="st-field">Its address on {network}<input type="url" value={address} onChange={event => setAddress(event.target.value)} /></label>
          <div className="st-actions">
            <button className="st-button primary" type="button" disabled={busy} onClick={() => void settle('posted')}>It is there</button>
            <button className="st-button" type="button" disabled={busy} onClick={() => void settle('not_posted')}>It is not there</button>
          </div>
        </> : null}
    <Outcome message={message} />
  </div>
}
