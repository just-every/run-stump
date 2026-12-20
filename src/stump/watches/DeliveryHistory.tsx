import { useState } from 'react'
import { runAction } from '../ui/api.ts'
import { useLoaded } from '../ui/kit.tsx'
import type { DestinationView, WatchView } from './ui-types.ts'

interface Delivery {
  event_id: string
  channel: 'slack' | 'webhook'
  finding_id: string | null
  state: 'pending' | 'delivered' | 'retry' | 'unknown' | 'rejected'
  attempts: number
  historical: boolean
  last_attempt_at: string | null
  next_attempt_at: string | null
  created_at: string
}
interface Page {
  deliveries: Delivery[]
  delivery_counts: Array<Pick<Delivery, 'channel' | 'state'> & { total: number }>
  next_delivery_cursor: string | null
}
const channelName = { slack: 'Slack', webhook: 'Webhook' }
const status = { delivered: 'confirmed', retry: 'retry', unknown: 'uncertain', pending: 'pending', rejected: 'rejected' }

function Records({ id, onRefresh }: { id: string; onRefresh(): Promise<void> }) {
  const [cursor, setCursor] = useState<string>()
  const { data, error, refresh } = useLoaded(async () => {
    const page = await runAction<Page>('stump.watches.manage', { action: 'get', watch_id: id, delivery_cursor: cursor })
    return { ...page, cursor }
  }, cursor)
  if (error) return <p className="st-error">{error} <button className="st-button" onClick={() => void refresh()}>Try again</button></p>
  if (!data || data.cursor !== cursor) return <p role="status">Loading alerts…</p>
  return <>
    {!data.delivery_counts.length ? <p>No alerts recorded.</p> : null}
    {(['slack', 'webhook'] as const).map(channel => {
      const counts = data.delivery_counts.filter(row => row.channel === channel)
      return counts.length ? <p key={channel}><strong>{channelName[channel]}</strong> · {counts.map(row => `${row.total} ${status[row.state]}`).join(' · ')}</p> : null
    })}
    {data.delivery_counts.some(row => row.state === 'unknown') ? <p role="status">Check uncertain attempts against the receiver’s records. Do not resend.</p> : null}
    <div className="st-actions">
      {cursor ? <button className="st-button" onClick={() => setCursor(undefined)}>Newest alerts</button> : null}
      {data.next_delivery_cursor ? <button className="st-button" onClick={() => setCursor(data.next_delivery_cursor!)}>Older alerts</button> : null}
      <button className="st-button" onClick={() => void Promise.all([refresh(), onRefresh()])}>Refresh status</button>
    </div>
    <ol aria-label="Alert records">{data.deliveries.map(row =>
      <li key={row.event_id + row.channel}>
        <strong>{channelName[row.channel]} · {status[row.state]}</strong> · {row.attempts} {row.attempts === 1 ? 'attempt' : 'attempts'}
        {row.historical ? ' · Historical only' : row.state === 'retry' && !row.next_attempt_at ? ' · No further retry' : null}
        <div className="st-meta">{new Date(row.last_attempt_at ?? row.created_at).toLocaleString()} · {row.event_id}</div>
        {row.finding_id ? <a href={`/app/listening?watch=${encodeURIComponent(id)}&finding=${encodeURIComponent(row.finding_id)}`}>View finding</a> : null}
      </li>)}</ol>
  </>
}

export function destinationNote(channel: Delivery['channel'], destination: DestinationView) {
  const { host, authority, blocked_by, requires_confirmation } = destination
  const label = channel === 'slack' ? 'Slack' : 'Signed webhook'
  if (blocked_by === 'business_stop') return `${label} alerts are off. Business Stop prevents confirmation and delivery.`
  const pause = blocked_by === 'global_pause' ? 'Global Pause is on.' : blocked_by === 'agent_pause' ? 'Agents are paused.' : ''
  if (!requires_confirmation) return pause
    ? `${label} alerts are on hold. ${pause} Check again after resume. No address change is needed.`
    : `${label} destination confirmed for ${host}.`
  const reason = authority === 'inherited' ? 'This address was inherited.' : 'The saved authorization is no longer valid.'
  const next = pause ? `${pause} After resume, an owner or admin` : 'An owner or admin'
  return `${label} alerts are off. ${reason} ${next} must re-enter the approved address for ${host} in Edit watch for future findings only.`
}

export function DeliveryHistory({ watch, onRefresh }: { watch: WatchView; onRefresh(): Promise<void> }) {
  const [open, setOpen] = useState(false)
  if (!watch.alerts?.slack && !watch.alerts?.webhook && !watch.deliveries.length) return null
  return <>
    {(['slack', 'webhook'] as const).map(channel => {
      const destination = watch.alerts?.[channel]
      return destination?.requires_confirmation || destination?.blocked_by
        ? <p key={channel} className="st-note">{destinationNote(channel, destination)}</p> : null
    })}
    <details className="st-deliveries" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Alert history</summary>
      {open ? <Records key={watch.deliveries[0]?.event_id} id={watch.id} onRefresh={onRefresh} /> : null}
    </details>
  </>
}
