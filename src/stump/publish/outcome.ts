// What became of a post once its call ran, in one line with a link, for the approval page and the agent.
// A call that ran is not a post that went out: the network can refuse it, or a check can hold it.
import type { ActionContext } from '../actions/types.ts'
import { wallTime } from './time.ts'

export interface After {
  id: string; state: string; network: string | null; url: string | null; scheduled_at: string | null; time_zone?: string | null
  hold: { reason?: string; detail?: string } | null; error: { code?: string; message?: string } | null
}
export interface OutcomeLink { uri: string; name: string }

/** The network never answered a request before the post was sent: it refused nothing. */
const UNREACHED = new Set(['server_error', 'network_error', 'network', 'timeout', 'ServerError'])

/** Enough to act on; the item's own page holds the rest. */
const short = (text: string) => text.length > 240 ? `${text.slice(0, 239)}…` : text

/** Why a failed post is not out: the network refused it, or could not be reached to take it. */
export const notPosted = (network: string, error: { code?: string; message?: string } | null) =>
  `Not posted. ${network} ${UNREACHED.has(error?.code ?? '') ? 'could not be reached' : 'refused it'}${error?.message ? `: ${short(error.message)}` : ''}`

function words({ state, network, scheduled_at, time_zone, hold, error }: After): string {
  const why = hold?.detail ?? hold?.reason ?? error?.message, because = why ? `: ${short(why)}` : ''
  switch (state) {
    case 'posted': return `Posted on ${network}`
    case 'partly_posted': return `Only partly posted on ${network}${because}`
    case 'uncertain': return `Not confirmed by ${network}${because}`
    case 'failed': return notPosted(String(network), error)
    case 'held': return `Not posted. Stump is holding it${because}`
    case 'paused': return 'Not posted. Publishing is paused'
    case 'scheduled': return `Scheduled on ${network} for ${scheduled_at === null ? 'an unknown time' : wallTime(Date.parse(scheduled_at), time_zone)}`
    default: return `Not posted. It is ${state.replace(/_/g, ' ')}`
  }
}

/** For an action that answers { item }. */
export const itemOutcome = (result: unknown, ctx: Pick<ActionContext, 'env'>) => outcomeLinks(ctx.env.AUTH_ORIGIN, [(result as { item: After }).item])

/** The post itself once it is out, else its page in Stump. */
export const outcomeLinks = (origin: string, items: After[]): OutcomeLink[] => items.map(item => ({
  uri: item.state === 'posted' && item.url ? item.url : `${origin}/app/compose?item=${encodeURIComponent(item.id)}`, name: words(item),
}))
