import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

// Buffer has no export file for its queue. This asks its API (https://developers.buffer.com) for everything the
// move needs and saves the answers as they came. It only reads. The key is the owner's own, made at
// https://publish.buffer.com/settings/api, taken from BUFFER_API_KEY and never written down.
const ENDPOINT = 'https://api.buffer.com'
export const QUERIES = {
  organizations: 'query { account { organizations { id name } } }',
  channels: `query Channels($organization: OrganizationId!) {
  channels(input: { organizationId: $organization }) {
    id name displayName service type timezone isDisconnected isLocked isQueuePaused
    postingSchedule { day paused times }
    metadata { ... on MastodonMetadata { serverUrl } }
  }
}`,
  posts: `query Posts($organization: OrganizationId!, $status: [PostStatus!], $since: DateTime, $after: String) {
  posts(first: 50, after: $after, input: { organizationId: $organization, filter: { status: $status, startDate: $since } }) {
    edges { node {
      id status text channelId channelService schedulingType dueAt sentAt createdAt updatedAt externalLink metricsUpdatedAt
      author { name } tags { name } notes { text } error { message }
      assets { ...file }
      metrics { type value unit }
      metadata {
        ... on TwitterPostMetadata { retweet { url } thread { text assets { ...file } } }
        ... on BlueskyPostMetadata { linkAttachment { url title text } thread { text assets { ...file } } }
        ... on MastodonPostMetadata { spoilerText thread { text assets { ...file } } }
        ... on LinkedInPostMetadata { firstComment linkAttachment { url title text } }
        ... on FacebookPostMetadata { type firstComment linkAttachment { url title text } }
        ... on InstagramPostMetadata { type firstComment }
      }
    } }
    pageInfo { hasNextPage endCursor }
  }
}
fragment file on Asset { type mimeType source ... on ImageAsset { image { altText } } }`,
}
const OPEN = ['scheduled', 'needs_approval', 'draft', 'error', 'sending']

/** Every answer the move needs, in order: the channels, then each page of open posts, then each page of sent ones. */
export async function bufferAnswers({ key, organization, since, fetch = globalThis.fetch, wait = seconds => new Promise(done => setTimeout(done, seconds * 1000)) }) {
  async function ask(query, variables) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(ENDPOINT, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) })
      if (response.status === 429 && attempt < 3) {
        const seconds = Number(response.headers.get('retry-after')) || 60
        if (seconds > 900) throw new Error(`Buffer's limit for this account is used up. Try again in ${Math.ceil(seconds / 60)} minutes.`)
        await wait(seconds)
        continue
      }
      if (response.status === 401) throw new Error('Buffer refused the key. Its owner makes a new one at https://publish.buffer.com/settings/api.')
      if (!response.ok) throw new Error(`Buffer answered HTTP ${response.status}.`)
      const answer = await response.json()
      // An answer with errors is short of something. A move from it would lose that without a word.
      if (answer.errors?.length) throw new Error(`Buffer answered an error: ${answer.errors.map(error => error.message).join('; ')}`)
      return answer
    }
  }
  if (!organization) {
    const { organizations } = (await ask(QUERIES.organizations)).data.account
    if (organizations.length !== 1) throw new Error(`This key sees ${organizations.length} organizations. Name one with --organization: ${organizations.map(row => `${row.id} (${row.name})`).join(', ')}`)
    organization = organizations[0].id
  }
  const answers = [await ask(QUERIES.channels, { organization })]
  for (const variables of [{ status: OPEN }, { status: ['sent'], ...(since ? { since } : {}) }]) {
    for (let after; ;) {
      const answer = await ask(QUERIES.posts, { organization, ...variables, ...(after ? { after } : {}) })
      answers.push(answer)
      const { hasNextPage, endCursor } = answer.data.posts.pageInfo
      if (!hasNextPage) break
      if (!endCursor || endCursor === after) throw new Error('Buffer says there are more posts and does not say where they start.')
      after = endCursor
    }
  }
  return { format: 'buffer-graphql', answers }
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: 'string' }, organization: { type: 'string' }, since: { type: 'string' } } })
  const key = process.env.BUFFER_API_KEY
  if (!key || !values.out || values.since && !/^\d{4}-\d{2}-\d{2}$/.test(values.since)) {
    throw new Error('Usage: BUFFER_API_KEY=… node scripts/stump/buffer-export.mjs --out FILE [--since YYYY-MM-DD] [--organization ID]')
  }
  const file = await bufferAnswers({ key, organization: values.organization, since: values.since && `${values.since}T00:00:00.000Z` })
  await writeFile(values.out, JSON.stringify(file), { mode: 0o600, flag: 'wx' })
  const posts = new Map(file.answers.slice(1).flatMap(answer => answer.data.posts.edges.map(edge => [edge.node.id, edge.node.status])))
  const statuses = {}; for (const status of posts.values()) statuses[status] = (statuses[status] ?? 0) + 1
  console.log(JSON.stringify({ file: values.out, channels: file.answers[0].data.channels.map(row => `${row.service} ${row.name}`), posts: statuses }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.code === 'EEXIST' ? 'That file exists. Name a new one: an earlier copy is worth keeping.' : error.message); process.exitCode = 1 })
}
