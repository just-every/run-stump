import { runAction } from '../ui/api.ts'
import { Outcome, PanelTitle, useRun } from '../ui/kit.tsx'
import type { MailState, NoticeList } from './list.ts'

export const loadNotices = () => runAction<NoticeList>('stump.calendar.notices', { action: 'list' })

/** Whether anybody hears of trouble by mail, said wherever a person might count on it. */
export function mailWords(mail: MailState): string | null {
  switch (mail.state) {
    case 'on': return null
    case 'not_set_up': return 'Nobody is told by mail when a post fails or a yes is waiting: this installation sends no mail. Look at Today each day, or let your agent tell you.'
    case 'off_for_you': return 'Your mail about posts that need you is off. Look at Today each day, or turn it on in Settings › Team.'
    case 'refused':
    case 'paused': return mail.note
  }
}

/** Posts that are partly out, and accounts to connect again. What failed, is held, unconfirmed or waits for a yes is in Held below. */
export const needsYou = (list: NoticeList) => list.items.filter(item => ['partly_posted', 'reconnect'].includes(item.kind))

export function NeedsYou({ list }: { list: NoticeList }) {
  const rows = needsYou(list), words = mailWords(list.mail)
  if (!rows.length && !words) return null
  return <section className="st-panel" aria-labelledby="today-needs">
    <PanelTitle icon="mail" id="today-needs">Needs you</PanelTitle>
    {rows.length ? <ul className="st-list">{rows.map(row => <li className="st-row" key={row.id}>
      <div className="st-row-main"><div className="st-name">{row.title}</div><div className="st-meta">{row.what}{row.reason && row.kind !== 'reconnect' ? ` ${row.reason}` : ''}</div></div>
      <a className="st-button quiet small" href={row.url}>{row.link}</a>
    </li>)}</ul> : null}
    {words ? <p className="st-meta" role="note">{words}</p> : null}
  </section>
}

/** The person's own switch, under Settings › Team. */
export function YourMail({ mail, onChange }: { mail: MailState; onChange(): void }) {
  const { busy, message, run } = useRun()
  const off = mail.state === 'off_for_you'
  async function set(on: boolean) {
    if (await run(() => runAction<MailState>('stump.calendar.notices', { action: 'set_mail', on, idempotency_key: crypto.randomUUID() }), () => on ? 'Mail is on.' : 'Mail is off for you.')) onChange()
  }
  return <div className="st-panel" id="your-mail">
    <div className="st-panel-head"><PanelTitle icon="mail" id="your-mail-title">Your mail</PanelTitle></div>
    <p>{mail.state === 'on' ? 'You get a mail when a post you can act on fails, is not confirmed or is held, when an account must be connected again, and when a post due within a day waits for your yes.' : mailWords(mail)}</p>
    {mail.state === 'not_set_up' ? null : <button className="st-button" type="button" disabled={busy} onClick={() => void set(off)}>{off ? 'Send me these mails' : 'Stop these mails'}</button>}
    <Outcome message={message} />
  </div>
}
