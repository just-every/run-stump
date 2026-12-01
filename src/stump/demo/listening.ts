import { canonicalUrl, type Finding } from '../lib/discovery/index.ts'
import { normaliseSource, normaliseTerms } from '../watches/model.ts'
import { COMPETITORS, DAY, FORUM_URL, HOUR, PRODUCT, type Sample } from './types.ts'

export function seedListening({ add, now, stamp }: Sample) {
  const watch = 'demo-dispatch-watch'
  const terms = normaliseTerms({ any: ['cover dispatcher', 'handover', 'crew calendar'] })
  const feed = FORUM_URL + '/discussions.xml'
  const source = normaliseSource({ kind: 'rss', url: feed }, terms)
  const checked = now - HOUR
  const next = checked + DAY
  add('stump_watches', {
    id: watch, name: 'Dispatch handovers', product_ids: JSON.stringify([PRODUCT]),
    terms: JSON.stringify(terms), sources: JSON.stringify([source]), interval_minutes: 1440, next_poll_at: next,
    ...stamp,
  })
  add('stump_watch_sources', {
    watch_id: watch, source_key: source.key, last_polled_at: checked, backfilled_at: checked, next_poll_at: next,
  }, ['watch_id', 'source_key'])

  const threads = [
    { slug: 'cover-dispatcher', author: 'marin_ops', hours: 1, points: 12,
      title: 'What should go in a cover dispatcher’s handover?',
      text: 'Our dispatcher is away next Tuesday. Should I give the cover dispatcher a printed crew calendar, a spreadsheet, or both?' },
    { slug: 'crew-calendar', author: 'casey_dispatch', hours: 5, points: 7,
      title: 'How do you share a crew calendar with subcontractors?',
      text: 'I want to share the visit order without copying every customer record into a new tool.' },
    { slug: 'friday-handover', author: 'jules_route', hours: 19, points: 4,
      title: 'A Friday handover checklist for a two-crew shop',
      text: 'We pin one short list of changes for the weekend: late bookings, access codes held by the office and who has the spare van.' },
    { slug: 'compare-crew-calendars', author: 'sam_dispatch', hours: 8 * 24, points: 5,
      title: 'Comparing crew calendars for a Friday handover',
      text: `We tried Juniper Calendar, ${COMPETITORS[0]} and ${COMPETITORS[1]} with two crews. Has anyone kept both crews on the same calendar?` },
    { slug: 'print-a-crew-calendar', author: 'leila_route', hours: 8 * 24, points: 3,
      title: 'Printing the crew calendar for a cover dispatcher',
      text: `Our cover dispatcher tried Juniper Calendar and ${COMPETITORS[0]}. The paper copy still helps when we hand over the early shift.` },
    { slug: 'split-a-crew-calendar', author: 'devon_dispatch', hours: 15 * 24, points: 2,
      title: 'Splitting the crew calendar by service area',
      text: `We tried ${COMPETITORS[1]} for the north route. What do other two-crew shops do?` },
  ]
  for (const thread of threads) {
    const published = now - thread.hours * HOUR
    const finding: Finding = {
      source: 'rss', source_id: thread.slug, source_ref: feed, kind: 'item',
      url: FORUM_URL + '/threads/' + thread.slug, title: thread.title, text: thread.text, author: thread.author,
      points: thread.points, published_at: new Date(published).toISOString(), links: [], counts: {},
    }
    add('stump_findings', {
      id: 'demo-finding-' + thread.slug, watch_id: watch, source: finding.source, url: finding.url,
      url_key: canonicalUrl(finding.url), title: finding.title, text: finding.text, author: finding.author,
      points: finding.points, published_at: published, raw: JSON.stringify(finding), source_key: source.key, created_at: now,
    })
  }
}
