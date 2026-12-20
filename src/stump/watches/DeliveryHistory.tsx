import { useState } from 'react'
import { runAction } from '../ui/api.ts'
import { useLoaded } from '../ui/kit.tsx'
import type { WatchView } from './ui-types.ts'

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

function Records({ id }: { id: string }) {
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
      <button className="st-button" onClick={() => void refresh()}>Refresh status</button>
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

export function DeliveryHistory({ watch }: { watch: WatchView }) {
  const [open, setOpen] = useState(false)
  const missing = (['slack', 'webhook'] as const).filter(channel => watch.alerts?.[channel]?.requires_confirmation)
  if (!watch.alerts?.slack && !watch.alerts?.webhook && !watch.deliveries.length) return null
  return <>
    {missing.length ? <p className="st-note">{missing.map(c => channelName[c]).join(' and ')} alerts are off. An owner or admin must re-enter the destination in Edit watch.</p> : null}
    <details className="st-deliveries" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Alert history</summary>
      {open ? <Records key={watch.deliveries[0]?.event_id} id={watch.id} /> : null}
    </details>
  </>
}
