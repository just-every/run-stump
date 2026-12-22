// The invented company that moves from Buffer, and the answers Buffer's API gives it.
//   node tests/stump/buffer-move/company.mjs DIRECTORY     writes buffer-answers.json, buffer-answers-later.json, buffer-comments.json and buffer-count.json
//
// Quillmere Studio Ltd, four people, two brands:
//   Quillmere   booking software for dance studios (London time): X, Bluesky and a LinkedIn company page
//   Barrefly    an app for dance teachers in the United States (Los Angeles time): Mastodon and Instagram
//   Ines Falkenrath, founder, owns every account and approves anything that names a price
//   Dov Marchetti, marketing, writes the English posts and fills the queue on Mondays
//   Priya Sundqvist, support, answers the comments and approves anything about how the product works
//   Tomas Achterberg, freelance, writes the German and Spanish posts
// How they use Buffer without having written it down: nothing goes out on a Friday afternoon, the German post is on
// Wednesday, old posts that did well are repeated after a season, and planning starts from last year's same month.
//
// Every shape is the one Buffer publishes for its GraphQL API (https://developers.buffer.com/reference.md and
// /guides/pagination.md, read 22 December 2026). Buffer's Help Center says the queue has no export of its own
// ("How to use Buffer's calendar feature", read the same day), so these answers are what a customer can get.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MOVE_DAY = '2027-03-08T08:30:00Z'
export const ORGANIZATION = '65f0a1b2c3d4e5f600000001'
export const PICTURES = 'https://buffer-media-uploads.s3.amazonaws.com'
const id = (group, n) => `66${group}${n.toString(16).padStart(20, '0')}`.slice(0, 24)
const people = Object.fromEntries([['ines', 'Ines Falkenrath'], ['dov', 'Dov Marchetti'], ['priya', 'Priya Sundqvist'], ['tomas', 'Tomas Achterberg']]
  .map(([key, name], n) => [key, { id: id('aa', n + 1), name, email: `${key}@quillmere.example`, avatar: '', isDeleted: false }]))
const tags = Object.fromEntries([['launch', 'Spring timetable launch'], ['evergreen', 'Evergreen'], ['january', 'January sign-ups']].map(([key, name], n) => [key, { id: id('ab', n + 1), name, color: '#0b7' }]))

const week = days => ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => ({ day, paused: !(days[day] ?? []).length, times: days[day] ?? [] }))
const channel = (n, service, type, name, displayName, timezone, postingSchedule, more = {}) => ({
  id: id('c0', n), name, displayName, service, type, serviceId: String(90000 + n), timezone, organizationId: ORGANIZATION, avatar: '', isDisconnected: false, isLocked: false, isQueuePaused: false,
  externalLink: null, descriptor: `${service} ${type}`, postingSchedule, linkShortening: { isEnabled: service === 'twitter', config: service === 'twitter' ? { domain: 'buff.ly', name: 'buff.ly' } : null },
  metadata: null, createdAt: '2024-02-01T10:00:00.000Z', updatedAt: '2027-03-01T10:00:00.000Z', ...more })
export const channels = [
  channel(1, 'twitter', 'profile', 'quillmere', 'Quillmere', 'Europe/London', week({ mon: ['09:15', '16:30'], tue: ['09:15'], wed: ['09:15', '12:00'], thu: ['09:15', '16:30'], fri: ['09:15'] })),
  channel(2, 'bluesky', 'profile', 'quillmere.example', 'Quillmere', 'Europe/London', week({ mon: ['10:00'], wed: ['10:00', '12:00'], thu: ['10:00'] }), { metadata: { serverUrl: 'https://pds.stump-test.example' } }),
  channel(3, 'linkedin', 'page', 'Quillmere Studio', 'Quillmere Studio', 'Europe/London', week({ tue: ['08:45'], thu: ['08:45'] })),
  channel(4, 'mastodon', 'profile', 'barrefly', 'Barrefly', 'America/Los_Angeles', week({ mon: ['08:00'], tue: ['08:00'], wed: ['08:00'], thu: ['08:00'], sat: ['09:30'] }), { metadata: { serverUrl: 'https://dance.example' } }),
  channel(5, 'instagram', 'business', 'barrefly_app', 'Barrefly', 'America/Los_Angeles', week({ tue: ['17:00'], fri: ['17:00'] })),
]
const [X, BLUESKY, LINKEDIN, MASTODON, INSTAGRAM] = channels.map(row => row.id)
const byId = new Map(channels.map(row => [row.id, row]))

/** The moment a wall-clock time falls on in a time zone, as Buffer stores it. */
export function local(zone, day, time) {
  const wall = Date.parse(`${day}T${time}:00Z`)
  const shown = at => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map(x => [x.type, x.value])); return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) }
  let at = wall
  for (let i = 0; i < 3; i++) at += wall - shown(at)
  return new Date(at).toISOString()
}

/** One uploaded picture as Buffer's `assets` lists it. `kind` tells the invented picture server what to answer. */
const picture = (name, altText, { mimeType = 'image/png', type = 'image' } = {}) => ({
  id: null, type, mimeType, status: 'ready', source: `${PICTURES}/${ORGANIZATION}/${name}`, thumbnail: `${PICTURES}/${ORGANIZATION}/${name}`,
  image: type === 'image' ? { altText, width: 1200, height: 800, isAnimated: false } : null, video: type === 'video' ? { altText: null, durationMs: 21000, width: 1080, height: 1920 } : null })

let made = 0
function post(channelId, status, at, text, more = {}) {
  const { author = 'dov', assets = [], tag = [], metadata = null, group = 'd0', n = ++made, ...rest } = more, row = byId.get(channelId)
  return {
    id: id(group, n), text, status, via: 'buffer', schedulingType: 'automatic', isCustomScheduled: false, shareMode: 'addToQueue', sharedNow: false, notificationStatus: null,
    dueAt: at, sentAt: status === 'sent' ? at : null, createdAt: '2027-02-22T09:00:00.000Z', updatedAt: '2027-03-05T15:00:00.000Z', channelId, channelService: row.service, externalLink: null,
    author: people[author], tags: tag.map(key => tags[key]), notes: [], assets, metadata, metrics: null, metricsUpdatedAt: null, error: null, ...rest }
}

const SITE = 'https://quillmere.example', APP = 'https://barrefly.example'
const LAUNCH = `${SITE}/spring?utm_source=twitter&utm_medium=social&utm_campaign=spring-timetable-27`
const queue = []
const at = (channelId, day, time) => local(byId.get(channelId).timezone, day, time)
const add = (channelId, day, time, text, more) => queue.push(post(channelId, 'scheduled', at(channelId, day, time), text, more))

// Quillmere on X: twelve posts, across the British change to summer time on 28 March.
add(X, '2027-03-08', '16:30', `The spring timetable tool is open to every studio today. ${LAUNCH}`, { tag: ['launch'], assets: [picture('spring-open.png', 'A studio timetable with five coloured classes on a Monday')] })
add(X, '2027-03-09', '09:15', 'Two teachers, one studio, same hour. Quillmere now shows the clash before you publish the week.', { tag: ['launch'], assets: [picture('clash.png', 'Two overlapping classes marked in orange')] })
add(X, '2027-03-10', '09:15', 'Neu: Der Stundenplan f\u00fcr Fr\u00fchling l\u00e4sst sich jetzt in einem Schritt kopieren. \u00dcbungsr\u00e4ume, Vertretungen und Preise ziehen mit um.', { author: 'tomas', assets: [picture('fruehling.png', 'Ein Stundenplan mit kopierter Fr\u00fchlingswoche')] })
add(X, '2027-03-11', '09:15', 'How do you handle a class that is full by Monday? Ours has a waiting list that fills itself.', { assets: [picture('waitlist.png', null)] })
add(X, '2027-03-11', '16:30', 'Moving a term of classes takes four steps.', { tag: ['launch'], metadata: { type: 'thread', threadCount: 3, thread: [
  { text: 'Moving a term of classes takes four steps.', assets: [picture('steps.png', 'Four numbered steps on a studio wall')] }, { text: '1. Copy last term. 2. Change the teachers. 3. Check the clashes. 4. Publish.', assets: [] }, { text: `The guide with screenshots: ${SITE}/guides/new-term`, assets: [] }] }, assets: [picture('steps.png', 'Four numbered steps on a studio wall')] })
add(X, '2027-03-15', '09:15', `Studios that publish the timetable a week earlier get fewer calls. What we measured: ${SITE}/blog/earlier-timetables?utm_source=twitter&utm_medium=social&utm_campaign=evergreen`, { tag: ['evergreen'] })
add(X, '2027-03-16', '09:15', 'Tip: put the room name first in the class title. Parents read the first three words on the door screen.', { assets: [picture('door-screen.png', 'A screen by a studio door listing three rooms')] })
add(X, '2027-03-17', '09:15', '\u00bfDas clases en dos salas? El horario de primavera avisa cuando una profesora est\u00e1 en las dos a la vez.', { author: 'tomas' })
add(X, '2027-03-22', '09:15', 'Before and after: the same Saturday, 41 classes, one page.', { assets: [picture('saturday-before.png', 'A crowded paper timetable'), picture('saturday-after.png', 'The same Saturday on one Quillmere page')] })
add(X, '2027-03-25', '16:30', 'Summer time starts on Sunday. Quillmere keeps every class at the hour on the door.', { assets: [picture('clocks.png', 'A wall clock moving one hour forward')] })
add(X, '2027-03-29', '09:15', 'The first Monday of summer time: the 09:15 post is still the 09:15 post.')
add(X, '2027-03-30', '09:15', `Last week of the spring timetable offer. ${LAUNCH}`, { tag: ['launch'], assets: [picture('last-week.png', 'A calendar with the last week of March ringed')] })
// Quillmere on Bluesky: eight.
add(BLUESKY, '2027-03-08', '10:00', 'The spring timetable tool opens today. Copy last term, change the teachers, publish.', { tag: ['launch'], assets: [picture('spring-open-square.png', 'A studio timetable with five coloured classes')] })
add(BLUESKY, '2027-03-10', '10:00', `We wrote down how forty studios plan a term. ${SITE}/blog/forty-terms`, { assets: [], metadata: { type: 'post', linkAttachment: { url: `${SITE}/blog/forty-terms`, title: 'How forty studios plan a term', text: 'What they do first, and what they leave late.', thumbnail: `${PICTURES}/${ORGANIZATION}/forty-terms.png` } } })
add(BLUESKY, '2027-03-10', '12:00', 'Mittwoch ist Probentag: So legt ihr Ersatzproben an, ohne den Plan neu zu schreiben.', { author: 'tomas', assets: [picture('probe.png', 'Eine Probe im gro\u00dfen Saal')] })
add(BLUESKY, '2027-03-11', '10:00', 'A photo wall of studio doors you sent us. The labels are the best part.', { assets: [picture('doors-large.png', 'Twelve studio doors with hand-made signs')] })
add(BLUESKY, '2027-03-15', '10:00', 'Which hour is your hardest to fill? Ours is Tuesday at two.')
add(BLUESKY, '2027-03-18', '10:00', 'Small thing we like: substitutes see only the classes they cover.', { assets: [picture('substitutes.png', 'A phone showing two classes to cover')] })
add(BLUESKY, '2027-03-24', '10:00', 'One page for the door, one for the phone, one for the accountant.', { assets: [picture('three-pages.png', 'Three printed pages side by side')] })
add(BLUESKY, '2027-03-31', '10:00', 'After the clocks change, this still goes out at ten.')
// Quillmere Studio, the LinkedIn company page: six.
for (const [day, text, more] of [['2027-03-09', 'We are opening the spring timetable tool to every studio.', { tag: ['launch'], metadata: { type: 'post', firstComment: LAUNCH.replace('twitter', 'linkedin') }, assets: [picture('spring-open.png', 'A studio timetable with five coloured classes on a Monday')] }],
  ['2027-03-11', 'What forty studios taught us about planning a term.', { metadata: { type: 'post', linkAttachment: { url: `${SITE}/blog/forty-terms`, title: 'How forty studios plan a term', text: 'What they do first.', thumbnail: null } } }],
  ['2027-03-16', 'Quillmere is hiring a support colleague in Leeds.', {}], ['2027-03-18', 'A year of substitutes: what the numbers say.', { assets: [picture('substitutes-year.png', null)] }],
  ['2027-03-23', 'Three pages every studio prints.', { assets: [picture('three-pages.png', 'Three printed pages side by side')] }], ['2027-03-30', 'Summer time and class times.', {}]]) add(LINKEDIN, day, '08:45', text, more)
// Barrefly on Mastodon: eight, across the American change on 14 March.
add(MASTODON, '2027-03-08', '08:00', 'Barrefly 4 is out: plan the warm-up, the barre and the centre on one page.', { assets: [picture('barrefly4.png', 'A phone showing a class plan in three parts')] })
add(MASTODON, '2027-03-09', '08:00', `Count-ins for 6/8, with sound. ${APP}/counts?utm_source=mastodon&utm_medium=social&utm_campaign=barrefly-4`, { assets: [picture('counts.png', null)] })
add(MASTODON, '2027-03-10', '08:00', 'A teacher asked for bigger numbers across the room. They are now 40% bigger.')
add(MASTODON, '2027-03-11', '08:00', 'A plan for a class of seven-year-olds, start to finish.', { metadata: { type: 'thread', threadCount: 2, thread: [{ text: 'A plan for a class of seven-year-olds, start to finish.', assets: [] }, { text: 'Two minutes of running, eight of floor work, a story, and one dance they chose.', assets: [] }] } })
add(MASTODON, '2027-03-13', '09:30', 'Saturday warm-up: slow swings, soft knees, long arms.', { assets: [picture('warmup.mp4', null, { mimeType: 'video/mp4', type: 'video' })] })
add(MASTODON, '2027-03-15', '08:00', 'The clocks moved yesterday. Your class plans did not.', { assets: [picture('plan-clock.png', 'A class plan next to a clock')] })
add(MASTODON, '2027-03-17', '08:00', 'What do you play for the cool-down?')
add(MASTODON, '2027-03-24', '08:00', 'Barrefly prints now. Two pages, large type.', { assets: [picture('prints.png', 'Two printed class plans')] })
// Barrefly on Instagram: six.
for (const [n, day] of ['2027-03-09', '2027-03-12', '2027-03-16', '2027-03-19', '2027-03-23', '2027-03-26'].entries()) add(INSTAGRAM, day, '17:00', `Barrefly class card ${n + 1} of 6`, { schedulingType: n === 1 ? 'notification' : 'automatic', metadata: { type: 'post', firstComment: '#danceteacher #classplan' }, assets: [picture(`card-${n + 1}.png`, null)] })
export const queued = queue

// Waiting for a colleague, unfinished, and two that Buffer failed to send.
export const waiting = [
  post(X, 'needs_approval', at(X, '2027-03-12', '09:15'), 'Quillmere for one studio is \u00a329 a month from April.', { author: 'dov', notes: [{ id: id('ac', 1), text: 'Ines, is the April price final?', author: people.dov, createdAt: '2027-03-05T14:00:00.000Z' }], assets: [picture('price.png', 'A price card for one studio')] }),
  post(BLUESKY, 'needs_approval', at(BLUESKY, '2027-03-17', '10:00'), 'Parents now get the class change by text within a minute.', { author: 'dov' }),
  post(MASTODON, 'needs_approval', at(MASTODON, '2027-03-18', '08:00'), 'Barrefly works without a signal once the plan is open.', { author: 'dov', assets: [picture('offline.png', 'A phone in flight mode showing a plan')] }),
  post(LINKEDIN, 'needs_approval', at(LINKEDIN, '2027-03-25', '08:45'), 'Quillmere for groups of studios, with prices.', { author: 'dov' }),
  post(X, 'draft', null, 'Thread idea: the five questions every new parent asks', {}),
  post(BLUESKY, 'draft', null, 'Noch ohne Bild: Sommerkurse planen', { author: 'tomas' }),
  post(X, 'error', at(X, '2027-03-04', '16:30'), 'Rehearsal rooms by the half hour are here.', { error: { message: 'X did not accept this post. Reconnect the channel and try again.' }, assets: [picture('rooms.png', 'A row of rehearsal rooms')] }),
  post(MASTODON, 'error', at(MASTODON, '2027-03-03', '08:00'), 'Three stretches for cold studios.', { error: { message: 'The server took too long to answer.' } }),
]

// A year of sent posts: three to five a week on each channel. Numbers a network did not report are 0 in Buffer's answer.
const metric = (type, value, unit = 'count') => ({ type, name: type, value, unit, description: '' })
const SUBJECTS = ['Copying last term', 'Substitute teachers', 'Waiting lists', 'Room clashes', 'The door screen', 'Class passes', 'Half-term camps', 'Exam weeks', 'Recital planning', 'New teachers', 'Parents and pick-up', 'Printed timetables']
const LINES = ['takes two minutes when the teachers stay the same.', 'is the question we hear most on Mondays.', 'works better when the room name comes first.', 'got simpler this week.', 'is what three studios asked us about.', 'looks different in a school with six rooms.', 'is worth checking before the holidays.']
export const sent = []
{
  const start = Date.parse('2026-03-09T00:00:00Z'), end = Date.parse('2027-03-06T00:00:00Z')
  const link = { twitter: n => `https://x.com/quillmere/status/${1890000000000000000n + BigInt(n)}`, bluesky: n => `https://bsky.app/profile/quillmere.example/post/3k${n.toString(36).padStart(11, 'a')}`,
    linkedin: n => `https://www.linkedin.com/feed/update/urn:li:share:${7300000000000000000n + BigInt(n)}`, mastodon: n => `https://dance.example/@barrefly/${113000000000000000n + BigInt(n)}`, instagram: n => `https://www.instagram.com/p/D${n.toString(36).padStart(10, 'Q')}/` }
  let n = 0
  for (let day = start; day < end; day += 86_400_000) {
    const date = new Date(day).toISOString().slice(0, 10), name = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(day).getUTCDay()]
    for (const row of channels) for (const time of row.postingSchedule.find(slot => slot.day === name).times) {
      if (n % 13 === 12) { n++; continue } // a slot nobody filled
      const k = n++, january = date.startsWith('2027-01'), best = date === '2027-01-12' && row.id === X
      const text = best ? `January sign-ups: open your term in an evening. ${SITE}/january?utm_source=twitter&utm_medium=social&utm_campaign=january-signups-27`
        : row.id === X && name === 'wed' ? `${SUBJECTS[k % 12]}: jeden Mittwoch ein Tipp f\u00fcr Studios. (${date})` : `${SUBJECTS[k % 12]} ${LINES[k % 7]} (${date})`
      const seen = best ? 48210 : 180 + (k * 37) % 900, notReported = k % 9 === 0
      const metrics = k % 40 === 7 ? null : [metric('impressions', notReported ? 0 : seen), metric('reactions', best ? 612 : (k * 7) % 41), metric('comments', k % 5 === 0 ? 1 + k % 4 : 0), metric('reposts', k % 11), metric('engagementRate', notReported ? 0 : Math.round(((k * 7) % 41) / seen * 10000) / 100, 'percentage')]
      sent.push({ ...post(row.id, 'sent', local(row.timezone, date, time), text, { group: 'e0', n: k + 1, author: name === 'wed' ? 'tomas' : 'dov', tag: january ? ['january'] : k % 17 === 0 ? ['evergreen'] : [] }),
        externalLink: k % 97 === 3 ? null : link[row.service](k), metrics, metricsUpdatedAt: metrics ? '2027-03-07T03:00:00.000Z' : null })
    }
  }
  // Posts a person was reminded to publish by hand: Buffer never saw them on the network.
  for (const row of sent.filter(row => row.channelId === INSTAGRAM).slice(-3)) Object.assign(row, { schedulingType: 'notification', notificationStatus: 'markedAsPublished', externalLink: null, metrics: null, metricsUpdatedAt: null })
}

// Comments nobody has answered, over the last four weeks.
const last = channelId => sent.filter(row => row.channelId === channelId).slice(-6)
export const comments = [[X, ['Does the waiting list text people?', 'Can I copy only one teacher?', 'We moved last week and love it']], [BLUESKY, ['Does this work for a circus school?', 'Habt ihr eine Demo auf Deutsch?']],
  [LINKEDIN, ['Who do I ask about ten studios?', 'Interested, please call', 'Is there an API?']], [MASTODON, ['Any chance of a tablet layout?', 'The new numbers are great']], [INSTAGRAM, ['Where is the link?', 'Price?', '\u00bfEst\u00e1 en espa\u00f1ol?', 'Love this card']]]
  .flatMap(([channelId, texts], c) => texts.map((text, n) => { const on = last(channelId)[n]; return {
    __typename: 'Comment', id: id('f0', c * 10 + n + 1), channelId, postId: on.id, parentId: null, text, author: { id: `person-${c}-${n}`, name: `Visitor ${c}${n}`, username: `visitor_${c}${n}`, avatar: '' },
    publicUrl: `${on.externalLink ?? 'https://www.instagram.com/barrefly_app/'}#comment-${c}${n}`, publishedAt: new Date(Date.parse(on.sentAt) + 7_200_000).toISOString(), status: 'unreplied', isOwnEngagement: false, isDeleted: false, isHidden: false, serviceType: byId.get(channelId).service } }))

const pages = (field, nodes, size) => Array.from({ length: Math.max(1, Math.ceil(nodes.length / size)) }, (_, page) => {
  const part = nodes.slice(page * size, (page + 1) * size), cursor = node => Buffer.from(node.id).toString('base64')
  return { data: { [field]: { edges: part.map(node => ({ cursor: cursor(node), node })), pageInfo: { startCursor: part.length ? cursor(part[0]) : null, endCursor: part.length ? cursor(part.at(-1)) : null, hasNextPage: (page + 1) * size < nodes.length, hasPreviousPage: false } } } }
})
const newest = rows => [...rows].sort((a, b) => (b.dueAt ?? '').localeCompare(a.dueAt ?? ''))
/** Every answer in the order the guide's queries ask for them; the comments stay in a file of their own. One sent post comes back on two pages, as it does when a post goes out between two reads. */
export function answers({ queue: open = [...queued, ...waiting], history = sent } = {}) {
  const past = newest(history), sentPages = pages('posts', past, 100)
  if (sentPages.length > 1) sentPages[1].data.posts.edges.unshift(sentPages[0].data.posts.edges.at(-1))
  return [{ data: { channels } }, ...pages('posts', open, 100), ...sentPages]
}
export const commentAnswers = () => pages('engagementInboxByChannelIds', comments, 100)
/** Buffer's API for this account: which query it is shows in its words, which page in `after`. */
export function api({ query, variables = {} }, state) {
  if (query.includes('account {')) return { data: { account: { organizations: [{ id: ORGANIZATION, name: 'Quillmere Studio' }] } } }
  const all = answers(state)
  if (query.includes('channels(')) return all[0]
  const list = all.slice(1).filter(answer => (answer.data.posts.edges[0]?.node.status === 'sent') === variables.status.includes('sent'))
  return variables.after ? list[list.findIndex(answer => answer.data.posts.pageInfo.endCursor === variables.after) + 1] : list[0]
}
export const file = list => JSON.stringify({ format: 'buffer-graphql', answers: list })

/** The same account in the shape of Buffer's retired v1 API, which an ordinary customer can no longer ask for. */
export function v1(open = [...queued, ...waiting], history = sent) {
  const seconds = value => value ? Math.floor(Date.parse(value) / 1000) : undefined
  const media = row => { const [first] = row.assets, card = row.metadata?.linkAttachment; return card ? { link: card.url, title: card.title, description: card.text } : first ? { photo: first.source, picture: first.source, thumbnail: first.thumbnail } : undefined }
  const update = row => ({ id: row.id, text: row.text, profile_id: row.channelId, status: row.status === 'sent' ? 'sent' : 'buffer', ...(['draft', 'needs_approval', 'error'].includes(row.status) ? { draft: true } : {}), due_at: seconds(row.dueAt), sent_at: seconds(row.sentAt), media: media(row),
    service_link: row.externalLink ?? undefined, statistics: row.metrics ? Object.fromEntries(row.metrics.map(item => [item.type, item.value])) : undefined })
  return JSON.stringify({ format: 'buffer-api-v1',
    profiles: channels.map(row => ({ id: row.id, service: row.service, service_type: row.type, service_username: row.name, formatted_username: row.displayName, timezone: row.timezone, schedules: row.postingSchedule.filter(slot => slot.times.length).map(slot => ({ days: [slot.day], times: slot.times })) })),
    updates: Object.fromEntries(channels.map(row => [row.id, { pending: open.filter(item => item.channelId === row.id).map(update), sent: history.filter(item => item.channelId === row.id).map(update) }])) })
}

/** What Buffer itself shows on move day: the numbers the move is checked against. */
export const counts = Object.fromEntries(channels.map(row => [row.name + ' (' + row.service + ')', {
  queued: queued.filter(item => item.channelId === row.id).length, waiting: waiting.filter(item => item.channelId === row.id).length, sent: sent.filter(item => item.channelId === row.id).length,
  unanswered: comments.filter(item => item.channelId === row.id).length, pictures: [...queued, ...waiting].filter(item => item.channelId === row.id).reduce((n, item) => n + item.assets.length, 0) }]))
export const ids = { X, BLUESKY, LINKEDIN, MASTODON, INSTAGRAM }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2] ?? '.'
  mkdirSync(directory, { recursive: true })
  const later = JSON.parse(JSON.stringify([...queued, ...waiting])), early = later.shift()
  writeFileSync(join(directory, 'buffer-answers.json'), file(answers()))
  writeFileSync(join(directory, 'buffer-answers-later.json'), file(answers({ queue: later, history: [...sent, { ...early, status: 'sent', sentAt: '2027-03-08T11:00:00.000Z', externalLink: 'https://x.com/quillmere/status/1890000000000099999' }] })))
  writeFileSync(join(directory, 'buffer-comments.json'), file(commentAnswers()))
  writeFileSync(join(directory, 'buffer-count.json'), JSON.stringify(counts, null, 2))
}
