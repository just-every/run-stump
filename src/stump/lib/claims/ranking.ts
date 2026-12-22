// "First" and "only" are claims where they rank something: "the first in town",
// "Bristol's only studio", "we were first". They are ordinary words in "first, call
// us", "your first visit" or "we only ask". Both patterns read folded text (lower
// case) and match the one word, with what stands around it in lookarounds. Where the
// words leave it open, they count: a claim that needs proof is not let through.

/** Among what it ranks: a field wide enough to make even "the first class" a claim. */
const FIELD = String.raw`(?:in|on|of|across|around|anywhere in) (?:town|(?:the|its|their|our|this) (?:\w+ )?(?:world|country|county|city|town|region|area|market|industry|field|kind|uk|us|eu)|europe|britain|england|scotland|wales|ireland|america|history|earth)\b|\bever\b`
const LATER_FIELD = String.raw`(?=[^.;:!?]*(?:${FIELD}))`
/** One of a series, which "the first" only counts off: "the first lesson is free". */
const IN_A_SERIES = String.raw`(?:visit|time|day|night|morning|week|weekend|month|year|quarter|term|season|lesson|class|session|appointment|booking|order|step|thing|part|half|page|chapter|question|one|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?`
const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december)'
/** What follows when the series word ends there; "the first class planner" goes on, and ranks a planner. */
const ENDS = String.raw`(?=\s*(?:[.,;:!?)]|$)|\s+(?:is|are|was|were|will|can|starts?|begins?|opens?|runs?|costs?|of|on|at|with|to|you|we|it|and|or|but|after|before|from|until|each|every|this|that|when|if|then|today|tomorrow|in (?:${MONTH}|your|our|the (?:morning|afternoon|evening|series|term)))\b)`
const COUNTS_OFF = String.raw`(?! (?:\w+ )?${IN_A_SERIES}\b${ENDS}(?![^.;:!?]*(?:${FIELD}))| of ${MONTH}\b| (?:come|aid|name)\b)`
/** An invitation to the reader: "be the first to hear about it". */
const INVITED = String.raw`(?<=\bbe (?:the )?)first to (?:know|hear|see|try|get|join|book|find out|learn|reply|comment)\b`
const OWN = String.raw`(?<!\b(?:your|my|our|his|her|their|at|let's) )`

const FIRST = [
  String.raw`(?<=(?:\bthe|(?<!\blet)'s)(?: very)? )(?!${INVITED})first\b${COUNTS_OFF}`,
  String.raw`(?<=\b(?:was|were|is|are|am|came|ranks?|ranked|rated|voted|placed|finished) |'re |'m )first\b${COUNTS_OFF}`,
  String.raw`(?<=\b(?:world|industry|national|global|european|uk|market)[- ])first\b`,
  String.raw`(?<=\ba )first\b(?= (?:for|in|of)\b|\s*(?:[.,;!]|$))`,
  // "A Bristol first: we open a sauna." and "We got there first."
  String.raw`(?<=\b(?:a|another) (?:[\w']+ )?)first\b(?=\s*:)`,
  String.raw`(?<=\b(?:did (?:it|this|that)|got (?:there|here)|thought of (?:it|this|that)|proud to be) )first\b(?=\s*(?:[.,;:!)]|$))`,
  String.raw`first\b(?=[- ]ever\b|-(?:class|rate)\b| and only\b|[- ]of[- ](?:its|their)[- ]kind\b)`,
  String.raw`${OWN}(?<!\bthe )(?!${INVITED})first\b(?= to \w| in (?!line\b|${MONTH}\b|the (?:morning|afternoon|evening)\b))`,
  String.raw`${OWN}first\b(?= )${LATER_FIELD}(?!,)`,
].join('|')

/** What "the only" may point at without ranking anything: "the only thing to bring is water". "The only day nursery" goes on, and ranks a nursery. */
const POINTS_AT = String.raw`(?! (?:thing|question|exception|rule|change|catch|request|time|day)s?\b(?:${ENDS}|(?=\s+(?:i|they|he|she|there|left|missing|worth|being|for)\b))(?![^.;:!?]*(?:${FIELD})))`
/** What an opening "Only" limits, where it is a number, an amount or a time: "Only three places left". "Only one studio in town" ranks. */
const LIMITS = String.raw`(?! (?:[\d$€£]|(?:an?|one(?![^.;:!?]*(?:${FIELD}))|two|three|four|five|six|seven|eight|nine|ten|few|if|when|until|till|this|today|tomorrow|tonight|bring|available|open)\b|(?:on|in|at|from|for|by) (?:\d|the\b|an?\b|noon\b|midday\b|${MONTH}\b|(?:mon|tues|wednes|thurs|fri|satur|sun)day)))`
const ONLY = [
  String.raw`(?<=(?:\bthe|(?<!\b(?:let|it|that|he|she|there|here))'s|\ws'(?<!\b(?:members|guests|adults|residents|ladies)'))(?: very| one and| first and)? )only\b${POINTS_AT}`,
  String.raw`(?<=\b(?:one|first|sole) and )only\b`,
  String.raw`(?<=\bone of (?:the )?)only\b`,
  String.raw`only\b(?= (?:we|ours|us)\b)`,
  String.raw`(?<=^\W*|[.:;!?–—]\s+)only\b${LIMITS}`,
].join('|')

/** "first" or "only" where it ranks something, as the source of a pattern over folded text. */
export const RANKING = `(?:${FIRST}|${ONLY})`
