import { refuse, refuseAct } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { findVoteRequests } from '../lib/claims/index.ts'
import { canonicalUrl, parseHttpUrl } from '../lib/discovery/url.ts'
import { publicByName } from '../net/address.ts'
import type { VenueRow } from '../venues/model.ts'
import type { RuleHold } from './holds.ts'

export const SHOW_HN_RULES = 'https://news.ycombinator.com/showhn.html'

export interface ShowHn {
  title: string | null
  demo_url: string
  destination: 'try' | 'signup_only'
}

export function isHackerNews(url: string | null): boolean {
  return !!url && new URL(url).hostname === 'news.ycombinator.com'
}

export const isShowHnTitle = (title: string) => /^Show HN: \S/i.test(title)

export function matchesShowHnDemo(demoUrl: string, submittedLinks: string[]): boolean {
  const demo = new URL(demoUrl)
  return submittedLinks.some(link => {
    const submitted = parseHttpUrl(link)
    return submitted !== null && submitted.hash === demo.hash && canonicalUrl(submitted.href) === canonicalUrl(demo.href)
  })
}

export async function showHnBrief(ctx: ActionContext, args: Args, venue: VenueRow): Promise<ShowHn> {
  if (!isHackerNews(venue.url)) refuse('invalid_arguments', { field: 'venue_id', reason: 'Choose a Hacker News venue.' })
  const supplied = typeof args.title === 'string' ? args.title.trim() : null
  if (supplied && findVoteRequests(supplied).length) await refuseAct(ctx, 'stump.launches.kit', 'show_hn', { rule: 'D-4', source: SHOW_HN_RULES }, { field: 'title', reason: 'Show HN does not allow asking for votes.' })
  // The named maker can carry forward their own title. Agent and third-party text
  // stays out of the brief because Hacker News reserves authorship for the maker.
  const title = ctx.door === 'person' && ctx.person.id === args.person_id ? supplied : null
  if (title !== null && (!isShowHnTitle(title) || /[\r\n]/.test(title))) refuse('invalid_arguments', { field: 'title', reason: 'Use a single title starting with “Show HN: ”.' })
  let demo: URL
  try { demo = new URL(String(args.demo_url).trim()) } catch { return refuse('invalid_arguments', { field: 'demo_url', reason: 'Enter the full address of the demo.' }) }
  if (!publicByName(demo)) refuse('invalid_arguments', { field: 'demo_url', reason: 'Enter a public web address for the demo.' })

  // The maker checks what visitors can actually do. A conventional signup URL is also flagged.
  const signup = /^(?:sign[-_]?up|register|wait[-_]?list|log[-_]?in|sign[-_]?in|coming[-_]?soon)(?:\.html?)?$/i
  const path = demo.pathname.replace(/%([\da-f]{2})/gi, (_, byte) => String.fromCharCode(Number.parseInt(byte, 16))).split('/')
  return { title, demo_url: demo.href, destination: args.destination === 'signup_only' || path.some(segment => signup.test(segment)) ? 'signup_only' : 'try' }
}

export function showHnHold(brief: ShowHn | null): RuleHold | null {
  return brief?.destination === 'signup_only' ? {
    rule: 'show_hn_try_it',
    reason: 'Show HN asks for something people can try. A landing page, signup or waitlist alone does not qualify. Prepare a hand-off with a link to the working demo.',
    source_url: SHOW_HN_RULES,
  } : null
}
