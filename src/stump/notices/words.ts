import { NETWORK_NAMES } from '../accounts/apps.ts'
import type { Matter } from './matters.ts'
import { unconfirmedWords } from './unconfirmed.ts'

// The words for what needs a person, the same in the mail, the tool and Today.
// A mail can be forwarded and is stored by others, so nothing here quotes a
// post, a customer or a network's own message: accounts, times and codes only.

const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`

/** "Wed 23 Dec, 09:00": the time on the zone's own clock. */
function wall(ms: number, zone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map(part => [part.type, part.value]))
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute}`
}
/** "Wed 23 Dec, 09:00 (America/New_York)": the time as the account's own calendar shows it. */
export const clock = (ms: number, zone: string) => `${wall(ms, zone)} (${zone})`

/** The planned times of the posts that wait, so a person knows which they are without a word of them: "Sat 16 Jan, 10:00; Sun 17 Jan, 10:00 (Europe/Berlin)". */
function plannedFor(posts: Matter['posts'], zone: string): string {
  const times = posts.flatMap(post => post.at === null ? [] : [wall(post.at, zone)]), named = times.slice(0, NAMED)
  return times.length ? `${named.join('; ')}${times.length > named.length ? `; and ${times.length - named.length} more` : ''} (${zone})` : ''
}

const networkOf = (network: string | null) => network ? (NETWORK_NAMES as Record<string, string>)[network] ?? network : 'the network'
const accountOf = (matter: Pick<Matter, 'account' | 'network'>) => matter.account ? `${matter.account} on ${networkOf(matter.network)}` : matter.network ? networkOf(matter.network) : 'no account'
const because = (code: string | null) => code ? ` (${code.replace(/[_.]+/g, ' ')})` : ''

export interface MatterWords { title: string; what: string; press: string; link: string }

export function matterWords(matter: Matter, now: number): MatterWords {
  const where = accountOf(matter), network = networkOf(matter.network), timed = matter.due === null ? '' : `, due ${clock(matter.due, matter.zone)}`
  switch (matter.kind) {
    case 'failed': return { title: `Not posted: ${where}${timed}`, what: `${network} did not take this post${because(matter.code)}. It does not go out by itself.`,
      press: 'Open the post, change it if it needs it, pick a new time and press Schedule.', link: 'Open the post' }
    case 'partly_posted': return { title: `Only partly posted: ${where}${timed}`, what: `The first part is out on ${network} and the rest is not${because(matter.code)}. The rest does not go out by itself.`,
      press: 'Open the post and press Post the rest.', link: 'Open the post' }
    case 'uncertain': return { title: `Not confirmed: ${where}${timed}`, what: `${unconfirmedWords(network, matter.code)} Stump does not send it again by itself.`,
      press: matter.network === 'bluesky' ? 'Open the post and press Look for it on Bluesky. If it is not found yet, look again later.' : 'Look at the account. If the post is there, open it here and press It is there. If it is not, look again tomorrow before you press It is not there: a post can take hours to show, and one sent again would then be up twice.', link: 'Open the post' }
    case 'held': if (matter.code === 'already_posted') return { title: `Held: ${where}${timed}`, what: 'The tool this post came from already sent it, so Stump does not send it again.',
      press: 'Open the post and discard this copy.', link: 'Open the post' }
      return { title: `Held: ${where}${timed}`, what: `${matter.step ?? `Stump stopped this post before it went out${because(matter.code)}.`} It does not go out by itself.`,
      press: 'Open the post, mend what stopped it, pick a new time and press Schedule.', link: 'Open the post' }
    case 'reconnect': {
      const since = matter.at === null ? '' : `Nothing has gone out there since ${clock(matter.at, matter.zone)}.`
      const heldFor = plannedFor(matter.posts.filter(post => post.held), matter.zone), stillFor = plannedFor(matter.posts.filter(post => !post.held), matter.zone)
      const held = matter.held ? `${count(matter.held, 'post is', 'posts are')} held and ${matter.held === 1 ? 'does' : 'do'} not go out by ${matter.held === 1 ? 'itself' : 'themselves'}${heldFor ? `, planned for ${heldFor}` : ''}.` : ''
      const scheduled = matter.scheduled ? `${count(matter.scheduled, 'post is', 'posts are')} still scheduled${stillFor ? `, for ${stillFor}` : ''}: ${matter.scheduled === 1 ? 'it goes' : 'they go'} out on time if you connect the account before then.` : ''
      const none = matter.held || matter.scheduled ? '' : 'No planned post waits on it.'
      return { title: `Connect again: ${where}`, what: [matter.step ?? 'The account no longer lets Stump post.', since, held, scheduled, none].filter(Boolean).join(' '),
        press: matter.held ? 'Connect the account again. Then open Today: one press puts back the held posts nobody has changed and whose time is still ahead. The others are listed there with the reason, to settle one by one. If you put one up by hand meanwhile, discard it in Stump, or it can go out twice.' : 'Connect the account again.', link: 'Connect the account' }
    }
    case 'reconnected': return { title: `Still held: ${where}`, what: `The account is connected again. ${count(matter.held, 'post it held meanwhile does', 'posts it held meanwhile do')} not go out by ${matter.held === 1 ? 'itself' : 'themselves'}.`,
      press: `Open Today and press Put back: posts nobody has changed go out at the times they had. Give each of the others a new time. ${['x', 'linkedin'].includes(matter.network ?? '') ? `Stump does not read your posts on ${network}: look there first, and discard in Stump what somebody put up by hand.` : 'First discard in Stump what somebody put up by hand: Stump looks for it, but cannot tell for an answer or a picture without words.'}`, link: 'Open Today' }
    case 'approval': {
      const posts = matter.scheduled > 1 ? `${matter.scheduled} posts` : 'a post', late = matter.due !== null && matter.due <= now
      return { title: `Waiting for a yes: ${posts}${matter.account || matter.network ? ` for ${where}` : ''}${timed}`,
        what: `${matter.asked_by ?? 'An agent'} asked to publish ${posts}. ${matter.due === null ? 'Nothing goes out until someone says yes.' : late ? 'Its time has passed without an answer, so it did not go out.' : matter.ends !== null && matter.ends < matter.due ? `The request ends ${clock(matter.ends, matter.zone)}: without a yes by then the post does not go out.` : 'Without a yes before that time it does not go out.'}`,
        press: late ? 'Decline it, or ask the agent to propose a new time.' : 'Open the request, read it, then press Approve or Decline.', link: 'Open the request' }
    }
  }
}

/** What goes out without anyone doing anything, in the day ahead. */
export interface GoingOut { posts: number; next: { at: number; zone: string; account: string | null; network: string | null } | null; paused: 'all' | 'some' | null }

export function goingOutWords(out: GoingOut): string {
  if (out.paused === 'all') return 'Publishing is paused, so nothing goes out until someone resumes it.'
  const some = out.paused === 'some' ? ' Some accounts are paused, and their posts wait.' : ''
  if (!out.posts || !out.next) return `No other post is scheduled for the next 24 hours.${some}`
  return `${count(out.posts, 'other post goes', 'other posts go')} out in the next 24 hours, the next for ${accountOf(out.next)} at ${clock(out.next.at, out.next.zone)}.${some}`
}

/** Requests whose own mail comes later: a person who is about to close the browser again can answer them all now. */
export interface Waiting { requests: number; next: { at: number; zone: string } | null }
const waitingWords = ({ requests, next }: Waiting) =>
  `${count(requests, 'more request to post waits', 'more requests to post wait')} for your yes${next ? `, the next due ${clock(next.at, next.zone)}` : ''}. You can answer ${requests === 1 ? 'it' : 'them'} now, or wait for the mail about ${requests === 1 ? 'it' : 'each'} a day before it is due.`

/** A mail names this many; the rest are counted, and the link shows them all. */
export const NAMED = 10

export interface NoticeMail { subject: string; text: string; html: string }

export function noticeMail(input: { product: string; accent: string; origin: string; matters: Matter[]; out: GoingOut; waiting: Waiting; now: number; escape(value: string): string }): NoticeMail {
  const { product, matters, origin, escape } = input
  const words = matters.slice(0, NAMED).map(matter => ({ ...matterWords(matter, input.now), url: matter.url })), more = matters.length - words.length
  const one = words[0]!, today = `${origin}/app`, settings = `${origin}/app/settings/team#your-mail`
  const heading = matters.length === 1 ? one.title : `${matters.length} things need you in ${product}`
  const subject = `${product}: ${matters.length === 1 ? one.title : `${matters.length} things need you, first: ${one.title}`}`.replace(/[\r\n\t]+/g, ' ')
  const rest = more > 0 ? `And ${more} more. See them all on Today: ${today}` : null
  const also = input.waiting.requests ? waitingWords(input.waiting) : null, approvals = `${origin}/agents/approvals`
  const why = `You get this mail because you can act on it. Each of these is told once. To stop these mails for yourself, open ${settings}`
  const text = [heading, ...words.map((item, index) => `${matters.length > 1 ? `${index + 1}. ${item.title}\n` : ''}${item.what}\nWhat to press: ${item.press}\n${item.url}`),
    ...(rest ? [rest] : []), ...(also ? [`Not due yet: ${also}\n${approvals}`] : []), `Still going out: ${goingOutWords(input.out)}`, why].join('\n\n')
  const button = `display:inline-block;padding:10px 18px;border-radius:8px;border:2px solid ${input.accent};color:#172033;font-weight:bold;text-decoration:none`
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(heading)}</title></head><body style="margin:0;font-family:Arial,sans-serif;background:#fff;color:#172033"><main style="max-width:480px;margin:0 auto;padding:32px 24px"><h1 style="font-size:22px">${escape(heading)}</h1>${words.map(item =>
    `<section style="margin:0 0 28px">${matters.length > 1 ? `<h2 style="font-size:16px;margin:0 0 8px">${escape(item.title)}</h2>` : ''}<p style="margin:0 0 8px">${escape(item.what)}</p><p style="margin:0 0 12px">${escape(item.press)}</p><a href="${escape(item.url)}" style="${button}">${escape(item.link)}</a></section>`).join('')
  }${rest ? `<p>And ${more} more. <a href="${escape(today)}">See them all on Today</a>.</p>` : ''}${also ? `<h2 style="font-size:16px;margin:0 0 8px">Not due yet</h2><p>${escape(also)} <a href="${escape(approvals)}">Open the requests</a>.</p>` : ''}<h2 style="font-size:16px;margin:0 0 8px">Still going out</h2><p>${escape(goingOutWords(input.out))}</p><p style="font-size:13px;color:#475569">You get this mail because you can act on it. Each of these is told once. <a href="${escape(settings)}">Stop these mails for yourself</a>.</p></main></body></html>`
  return { subject: subject.length > 200 ? `${subject.slice(0, 199)}…` : subject, text, html }
}
