// When a counted number is a claim. "Two minutes of running", "a 45-minute class" and "three
// steps, below" say how long something lasts or how much there is of it, and need no proof.
// "Set up in 5 minutes", "saves two hours a week" and "trusted by 500 teams" state a result or
// a promise, and do. A percentage, a multiple or a price is never read here: those are always
// the sentence's measure (extract.ts).

import type { FoundNumber } from './numbers'
import { foldText } from './sentences'

type Group = 'time' | 'step' | 'line' | 'people' | 'place' | 'thing' | 'product'

const GROUPS: Record<string, Group> = {
  second: 'time', minute: 'time', hour: 'time', day: 'time', week: 'time',
  step: 'step', line: 'line',
  user: 'people', customer: 'people', team: 'people', company: 'people', developer: 'people', engineer: 'people',
  language: 'place', region: 'place', country: 'place',
  request: 'thing', query: 'thing', seat: 'thing', site: 'thing', app: 'thing',
  // Counted only of software or of its reception.
  millisecond: 'product', click: 'product', integration: 'product', connector: 'product', download: 'product', star: 'product',
}
const groupOf = (n: FoundNumber) => (n.kind === 'count' && Object.hasOwn(GROUPS, n.unit) ? GROUPS[n.unit] : undefined)
/** This many people, teams or customers is a statement of reach, however it is worded. */
const REACH = 100

/** Between two words of one statement; bounded, so a very long clause stays quick to read. */
const GAP = '.{0,200}'
const FEW = '(?:just |only |about |around |under |less than |fewer than |as little as |no more than |over |more than |nearly |almost |up to )*'
const SETUP = '(?:set ?up|setting (?:\\w+ )?up|install\\w*|onboarding|sign(?:ing)? ?up|migrat\\w+|get(?:ting)? started|check ?out)'
const TASK = `(?:${SETUP}|import\\w*|export\\w*|switching|copying|moving|publishing|scheduling|booking|planning|creating|building|connecting|invoicing|reporting)`

/** What makes a length of time a result or a promise; "#time" stands for the count and its unit. */
const TIME_RESULT = new RegExp([
  `\\b(?:within|under|inside|less than|fewer than|instead of|down to|down from) ${FEW}#time`,
  `\\bfrom #time (?:\\S+ ){0,4}to ${FEW}#time`,
  '#time (?:(?:a|per|every) \\w+ |\\S+ )?(?:faster|quicker|sooner|shorter|less|fewer|saved|back)\\b',
  '\\b(?:saves?|saved|saving|savings|reduc\\w+|shav\\w+|slash\\w*|frees? up|freed up|reclaim\\w*|wins? back|used to take)\\b|\\b(?:gives?|gets?) (?:\\S+ ){0,3}back\\b',
  `\\btook ${FEW}#time${GAP}\\btakes?\\b|\\b(?:not|no more) #time|^#time and you(?:r|'re)?\\b`,
  `\\bcuts #time|\\b(?:cuts?|cutting)\\b${GAP}\\b(?:by|to|from|off)\\b`,
  `\\b(?:now|only|just) takes? ${FEW}#time|\\btakes? (?:just|only|under|less|as little|no more)\\b`,
  `\\b${TASK}\\b${GAP}\\btakes? ${FEW}#time`,
  `#time (?:flat|(?:from )?${SETUP})\\b`,
  '#time of (?:work|effort|typing)\\b|\\b(?:admin|paperwork)\\b',
  '\\b(?:trial|refund\\w*|money back|warrant\\w+|uptime|downtime|promise[sd]?|guarantee[sd]?)\\b|\\bfree for #time|#time free\\b',
  '#time (?:a day |a week )?(?:support|delivery|shipping|turnaround|response)\\b',
].join('|'))
/** "Set up in 5 minutes" is a result; "Class starts in 10 minutes" says when. */
const DONE_IN = new RegExp(`\\bin ${FEW}#time`)
const HAPPENS_IN = new RegExp([
  `\\b(?:(?:re)?opens|starts|begins|ends|closes|launches|leaves|resumes|returns|back|see you|meet(?: us)?)(?: \\S+)? in ${FEW}#time`,
  `\\b(?:doors|gates|bookings?|tickets|classes|lessons|sales|registrations?|we)(?: will|'ll)? (?:re)?(?:open|start|begin|close|end|launch|leave|resume|return)(?: \\S+)? in ${FEW}#time`,
  `(?:\\b(?:is|are|be)|'s|'re) in ${FEW}#time`,
  `^in ${FEW}#time\\b${GAP}\\b(?:(?:re)?opens?|starts?|begins?|ends?|closes?|launch(?:es)?|resumes?|returns?)\\b`,
].join('|'))

const STEP_RESULT = new RegExp(`\\b${SETUP}\\b|\\b(?:now|only|just) takes?\\b|\\btakes? (?:just|only|fewer|less|no more)\\b|\\bin (?:just|only|under|fewer than|less than|as little as)\\b`)
const LINE_RESULT = /#line of (?:code|config\w*|script|javascript|html|css)\b/

/** Who uses the product, whatever they are called: "trusted by 500 studios", "2,000 schools and counting". */
const USED_BY = '\\b(?:trusted|used|loved|chosen|picked|rated|joined|recommended) by\\b'
const USE = '#people (?:\\S+ ){0,2}(?:use|trust|love|chose|choose|rely on|relies on|switched to|depend on)'
const AUDIENCE = new RegExp(`${USED_BY} ${FEW}#people|${USE} (?:it|us|our|this)\\b|#people (?:worldwide|and counting)\\b`)
const NAMED_AUDIENCE = new RegExp(`${USE}\\b|\\bjoin ${FEW}#people`)
const PEOPLE_RESULT = new RegExp(`${USED_BY}|#people already\\b|\\b(?:join|serves?|served|helps?|helped|powers?|onboarded|supports?|includes?|handles?|reached|passed|over|more than|nearly|almost) ${FEW}#people`)
const PLACE_RESULT = new RegExp(`(?:${USED_BY}|\\b(?:available|supports?|supported|translated|works?|ships?|live)\\b)${GAP}#place`)
const THING_RESULT = /\b(?:supports?|includes?|included|handles?|serves?|served|runs?|per|up to)\b/

/** A product or company named beside an occasion: "Join Brightwell for a 45-minute class", "Brightwell is at the fair for two days". */
const OCCASION = /\b(?:join|meet|visit|watch|webinar|workshop|event|fair|talk|tour|stream|open day|doors|closed|at the|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b/

/**
 * Whether one of a clause's counts states a result, a reach or a promise. `text` is the clause
 * with its links blanked, so `numbers` keep their offsets. `named` is true when the clause
 * names the product, the company or a competitor: a count beside a name is about it, unless it
 * is only the length of an occasion. `subject` is true when the clause is about a product it
 * does not name ("It takes two minutes").
 */
export function countsAreClaim(text: string, numbers: readonly FoundNumber[], about: { named: boolean; subject: boolean }): boolean {
  const found = new Set<Group>()
  let marked = ''
  let cursor = 0
  let reach = false
  for (const n of numbers) {
    const group = groupOf(n)
    // Any other noun is read as people only at a size that says how widely the product is used.
    const crowd = n.kind === 'count' && n.unit !== '' && n.value >= REACH
    if (!group && !crowd) continue
    if (group) found.add(group)
    if (group === 'people' && crowd) reach = true
    marked += `${text.slice(cursor, n.start)}#${group ?? 'people'}`
    cursor = n.end
  }
  if (cursor === 0) return false
  const said = foldText(marked + text.slice(cursor)).replace(/-/g, ' ').replace(/\s+/g, ' ').trim()
  if (found.has('product') || reach || AUDIENCE.test(said) || (about.named && NAMED_AUDIENCE.test(said))) return true

  if (found.has('time')) {
    if (TIME_RESULT.test(said) || (DONE_IN.test(said) && !HAPPENS_IN.test(said))) return true
    if (about.subject && /^(?:and )?(?:it|this|that)(?: \S+)? takes?\b/.test(said)) return true
    if (about.named && !OCCASION.test(said)) return true
  }
  const others = [...found].some((group) => group !== 'time')
  // "Orbit has 3 regions", "It handles 40 users", "Includes 5 seats".
  if (others && (about.named || (about.subject && /^(?:and )?(?:it\b|(?!this\b|its\b)[a-z]{3,}s\b)/.test(said)))) return true
  return (found.has('step') && STEP_RESULT.test(said))
    || (found.has('line') && LINE_RESULT.test(said))
    || (found.has('people') && PEOPLE_RESULT.test(said))
    || (found.has('place') && PLACE_RESULT.test(said))
    || (found.has('thing') && THING_RESULT.test(said))
}

/** A count of something a promise can be about, whether or not the count is itself a claim ("zero fees for 30 days"). */
export const hasListedUnit = (n: FoundNumber) => groupOf(n) !== undefined
