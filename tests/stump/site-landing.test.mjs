// The homepage shows what the tool has: its pictures are read against the tool's
// own words, counts, networks and invented company, so a change to either side
// that parts them fails here.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const root = new URL('../../', import.meta.url)
const vite = await createServer({ root: root.pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
after(() => vite.close())
const load = path => vite.ssrLoadModule('/src/' + path)
const read = path => readFile(new URL(path, root), 'utf8')

const html = async name => renderToStaticMarkup(createElement((await load('site/landing/pictures.tsx'))[name]))
const items = (markup, className) => [...markup.matchAll(new RegExp(`class="${className}">([^<]*)<`, 'g'))].map(([, text]) => text.replaceAll('&#x27;', "'"))

test('the network list is every network Stump connects to, and names no other', async () => {
  const [{ NETWORK_NEEDS }, { NETWORKS, NETWORK_NAMES }] = await Promise.all([load('site/landing/pictures.tsx'), load('stump/accounts/apps.ts')])
  assert.deepEqual(NETWORK_NEEDS.map(([network]) => network).sort(), NETWORKS.map(network => NETWORK_NAMES[network]).sort())
  const { Landing } = await load('site/landing/Landing.tsx')
  const page = renderToStaticMarkup(createElement(Landing))
  for (const other of ['Threads', 'TikTok', 'YouTube', 'Pinterest', 'Reddit', 'Google']) assert.ok(!page.includes(other), other)
})

test('the composer picture counts its post as the tool counts it, tagged link included', async () => {
  const [{ countText }, { NETWORK_NAMES }, { PROOF, CLAIM_TEXT }, markup] = await Promise.all([load('stump/lib/text/index.ts'), load('stump/accounts/apps.ts'), load('stump/demo/types.ts'), html('Composer')])
  const post = /class="lp-master">([^<]*)<span class="lp-master-link">([^<]*)</.exec(markup)
  assert.equal(post[2], PROOF)
  assert.ok(post[1].includes(CLAIM_TEXT))
  const shown = items(markup, 'lp-variant-name').map((name, index) => [name, items(markup, 'lp-variant-count')[index]])
  assert.equal(shown.length, 4)
  for (const [name, count] of shown) {
    const network = Object.keys(NETWORK_NAMES).find(key => NETWORK_NAMES[key] === name)
    // The tags a post's own link goes out with (src/stump/links/tag.ts); the content label is 16 letters.
    const text = `${post[1]}${post[2]}?utm_source=${network}&utm_medium=social&utm_content=${'a'.repeat(16)}`
    const { count: used, limit } = countText({ network }, text)
    assert.equal(count, `${used} / ${limit.toLocaleString('en-US')}`, name)
  }
})

test('the pictures use the words of the screens they copy', async () => {
  const [{ ROUTE_LABELS, STATUS_LABELS }, { JOB_WORDS }] = await Promise.all([load('stump/venues/kinds.ts'), load('stump/watches/finding-view.ts')])
  const venues = await html('Venues'), routes = items(venues, 'lp-chip'), statuses = items(venues, 'lp-row-status')
  assert.deepEqual([routes.length, statuses.length], [3, 4])
  for (const route of routes) assert.ok([...Object.values(ROUTE_LABELS), 'Pitch'].includes(route), route)
  for (const status of statuses) assert.ok(Object.values(STATUS_LABELS).includes(status), status)
  // A finding away from the company's own accounts goes to a person; the page never shows Stump answering it.
  assert.ok((await html('Inbox')).includes(JOB_WORDS.handoff_brief))
  assert.ok(!(await html('Inbox')).includes(JOB_WORDS.reply))
  const screens = {
    Composer: ['src/routes/app.compose.tsx', ['Schedule all', 'Add to queue']],
    Checks: ['src/routes/app.compose.tsx', ['claim', 'matched', 'Disclosure · ', 'in place', 'No near-duplicates']],
    Handoff: ['src/stump/handoffs/ui/', ['Your own words', 'Copy your words', 'Record the link', 'Post in: ', 'Members post', 'No AI-written text']],
    Ledger: ['src/routes/app.ledger.tsx', ['When', 'Where', 'Who', 'Route', 'State', 'First-week performance', 'Likes', 'Reposts', 'Replies']],
  }
  for (const [name, [path, words]] of Object.entries(screens)) {
    const files = path.endsWith('/') ? (await readdir(new URL(path, root))).filter(file => /\.tsx?$/.test(file)).map(file => path + file) : [path]
    const screen = (await Promise.all(files.map(read))).join('\n'), picture = await html(name)
    for (const word of words) {
      assert.ok(picture.includes(word), `${name} shows ${word}`)
      assert.ok(screen.includes(word), `${path} has ${word}`)
    }
  }
  assert.doesNotMatch(await html('Ledger'), /signup/i)
})

test('the company in the pictures is the one the demo opens', async () => {
  const demo = (await Promise.all(['community', 'company', 'listening', 'publishing', 'types'].map(name => read(`src/stump/demo/${name}.ts`)))).join('\n')
  const pictures = (await Promise.all(['Steps', 'Venues', 'Composer', 'Handoff', 'Inbox', 'Ledger', 'Checks'].map(html))).join('\n')
  for (const name of ['Field Notes Forum', 'The Dispatch Roundup', 'Workshop Radio', 'Elena Park', 'Nadia Flores', 'tomas_reed', 'I work on Juniper Calendar.', 'What should go in a cover dispatcher’s handover?']) {
    assert.ok(pictures.includes(name), `pictures show ${name}`)
    assert.ok(demo.includes(name), `demo has ${name}`)
  }
})

test('the keys and the mail in the pictures read as the tool writes them', async () => {
  const keys = await html('Keys'), screen = await read('src/modules/agent-door/own-keys-page.ts')
  for (const word of ['Keys', 'Look only', 'Look and work', 'Can call', 'end date', 'Last used', 'Not used yet', 'Stop']) {
    assert.ok(keys.includes(word), `Keys shows ${word}`)
    assert.ok(screen.includes(word), `the keys page has ${word}`)
  }
  const { goingOutWords, matterWords } = await load('stump/notices/words.ts'), at = Date.parse('2026-12-23T21:00:00Z')
  const words = matterWords({ kind: 'failed', account: '@juniper_demo', network: 'x', due: at, zone: 'America/Denver', code: 'credits_exhausted' }, at)
  const mail = (await html('Mail')).replaceAll('&#x27;', "'")
  for (const text of [words.title, words.what, words.press, words.link, 'Still going out', goingOutWords({ posts: 0, next: null, paused: null })]) assert.ok(mail.includes(`>${text}<`), text)
})

test('the command on the page is the first one in the install doc', async () => {
  const [, command] = /```sh\n(.+)\n```/.exec(await read('docs/install.md'))
  assert.equal(/<code>(.*)<\/code>/.exec(await html('Terminal'))[1].replaceAll('<wbr/>', ''), command)
})
