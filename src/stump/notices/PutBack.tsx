import { useCallback, useState } from 'react'
import { runAction } from '../ui/api.ts'
import { Outcome, useLoaded, useRun, when } from '../ui/kit.tsx'
import type { PutBackPreview, PutBackResult } from '../publish/put-back.ts'
import type { NoticeEntry } from './list.ts'

const TOOL = 'stump.items.schedule'
const posts = (count: number) => `${count} ${count === 1 ? 'post' : 'posts'}`

/** An account that is connected again and still holds posts: what one press puts back at its own time, and what stays and why. */
export function PutBack({ row, onChange }: { row: NoticeEntry; onChange(): void }) {
  // The posts looked at: all of them, or the ones the look before left for the next.
  const [only, setOnly] = useState<string[] | null>(null)
  const load = useCallback(() => runAction<PutBackPreview>(TOOL, { action: 'put_back_preview', account_id: row.subject_id, ...(only ? { item_ids: only } : {}) }), [row.subject_id, only])
  const { data, error, refresh } = useLoaded(load, only?.join())
  const { busy, message, run } = useRun()
  const back = data?.goes_back ?? [], stays = data?.left_out.filter(post => !['next_call', 'not_asked'].includes(post.reason)) ?? [], next = data?.left_out.filter(post => post.reason === 'next_call') ?? []
  // Where Stump cannot read the account at all, the note above the list says it once for every post.
  const everyOne = back.every(post => post.look_first)
  async function press() {
    // The press covers the posts on screen, for the sign-in they were read under: anything that changed since stays.
    const done = await run(() => runAction<PutBackResult>(TOOL, { action: 'put_back', account_id: row.subject_id, item_ids: back.map(post => post.item_id), expected_revision: data!.revision, idempotency_key: crypto.randomUUID() }),
      result => `${posts(result.put_back.length)} put back${result.put_back.length < back.length ? `; ${posts(back.length - result.put_back.length)} not, see below` : ''}${result.put_back.some(post => post.state === 'paused') ? ', paused until publishing resumes' : ''}.`)
    if (only) setOnly(null) // and reads them all again
    else await refresh()
    if (done) onChange()
  }
  return <li className="st-row st-stack">
    <div className="st-row-main"><div className="st-name">{row.title}</div><div className="st-meta">{row.what}</div></div>
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    {back.length ? <>
      {data!.notes.map(note => <p className="st-meta" key={note}>{note}</p>)}
      <p className="st-meta">Goes out as it was approved:</p>
      <ul className="st-list" aria-label="Goes back">{back.map(post => <li className="st-meta" key={post.item_id}>{when(post.scheduled_at)}: <a href={`/app/compose?item=${encodeURIComponent(post.item_id)}`}>“{post.words}”</a>{post.look_first && !everyOne ? '. Look for it there first' : ''}</li>)}</ul>
      <div className="st-actions st-spaced"><button className="st-button primary" type="button" disabled={busy} onClick={() => void press()}>Put {posts(back.length)} back</button></div>
    </> : null}
    {next.length ? <div className="st-actions st-spaced"><span className="st-meta">{next.length} more {next.length === 1 ? 'post' : 'posts'} to look at after these.</span>
      <button className="st-button quiet small" type="button" disabled={busy} onClick={() => setOnly(next.map(post => post.item_id))}>Look at the next ones</button></div> : null}
    {stays.length ? <>
      <p className="st-meta">Stays until you decide about it:</p>
      <ul className="st-list" aria-label="Stays">{stays.map(post => <li className="st-meta" key={post.item_id}>
        <a href={`/app/compose?item=${encodeURIComponent(post.item_id)}`}>“{post.words}”</a>{post.scheduled_at ? `, planned for ${when(post.scheduled_at)}` : ''}. {post.why}
      </li>)}</ul>
    </> : null}
    <Outcome message={message} />
  </li>
}
