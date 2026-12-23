import { expireAuthority } from './stump/agent-door/retention.ts'
import { expireSignInRows } from './modules/operator-auth/index.mjs'
import { withDemo } from './modules/demo/index.mjs'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from './first-run.json'
import { rejectedResponse } from './base/rejected-response'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { authResponse, businessSettings, operatorAuth, runtimeBindings, type Bindings } from './auth.server'
import { identity } from './identity'
import { isAgentDoorPath } from './modules/agent-door/index.ts'
import { MCP_BODY_BYTES, agentsPageRedirect, handleAgentDoor, withProtocolHint } from './stump/agent-door/index.ts'
import { consentCallback } from './stump/accounts/callback.ts'
import { appDocumentGate } from './stump/http/app-gate.ts'
import { importDoorResponse } from './stump/imports/door.ts'
import { personDoorResponse } from './stump/http/routes.ts'
import { shortLinkResponse } from './stump/links/redirect.ts'
import { readCapped } from './stump/http/body.ts'
import { REVIEW_PATH } from './stump/drafting/review-links.ts'
import { reviewPage } from './stump/drafting/review-page.tsx'
import { publishDue } from './stump/publish/tick.ts'
import { tellPeople } from './stump/notices/send.ts'
import { tickHandoffs } from './stump/handoffs/refresh.ts'
import { pollDueRulePages } from './stump/venues/review.ts'
import { pollDueChangelogs } from './stump/changelogs/feeds.ts'
import { dropLapsedChoices } from './stump/accounts/meta.ts'
import { isMetaRequest, metaRequestResponse } from './stump/accounts/meta-requests.ts'
import { expireLapsedAccounts } from './stump/accounts/store.ts'
import { PICTURE_PATH, pictureResponse } from './stump/publish/post-pictures.ts'
import { pollDueWatches } from './stump/watches/scheduled.ts'
import { snapshotDuePosts } from './stump/ledger/performance.ts'
import { seedStumpDemo } from './stump/demo/seed.ts'
import { applyFirstRun } from './stump/first-run.ts'
import { companyHomeResponse } from './stump/http/company-home.ts'

const api = new Hono<{ Bindings: Bindings }>()
api.get('/health', (context) => context.json({ status: 'ok', ...deploymentHealth(context.env) }))

// Start documents keep their own cache policy and add no-transform, so no proxy
// rewrites the HTML React hydrates (Cloudflare's email address obfuscation
// honours it; src/base/hydration/README.md). No other page may frame them, so a
// click on another site never lands on a signed-in person's screen.
function noTransform(response: Response): Response {
  const headers = new Headers(response.headers), policy = headers.get('cache-control')
  headers.set('cache-control', policy ? `${policy}, no-transform` : 'no-transform')
  if (!headers.has('content-security-policy')) headers.set('content-security-policy', "frame-ancestors 'none'")
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

// The agent door's own pages and policy routes (approvals, Pause, the policy) take
// bodies of a few fields; each is read to at most 1 MiB before the
// door sees it. POST /mcp keeps the door's own capped read.
const AGENT_BODY_BYTES = 1024 * 1024
async function agentDoorRequest(request: Request, path: string): Promise<Request | Response> {
  if (path === '/mcp' || ['GET', 'HEAD'].includes(request.method) || !request.body) return request
  const bytes = await readCapped(request, AGENT_BODY_BYTES)
  if (!bytes) return Response.json({ code: 'request_too_large', max_bytes: AGENT_BODY_BYTES }, { status: 413, headers: { 'cache-control': 'no-store' } })
  const headers = new Headers(request.headers); headers.delete('content-length')
  return new Request(request.url, { method: request.method, headers, body: bytes })
}

const worker: ExportedHandler<Bindings> = {
  // The scheduler tick: due items go out unless a Pause covers them (src/stump/publish/tick.ts).
  async scheduled(controller, env) {
    const bindings = runtimeBindings(env), now = controller.scheduledTime
    try {
      try {
        await expireLapsedAccounts(bindings, now)
        await dropLapsedChoices(bindings.DB, now)
        await publishDue(bindings, now)
      }
      // What just failed or is held reaches the people who can act (src/stump/notices/send.ts), also when the step before it broke.
      finally { await tellPeople(bindings, now) }
    }
    finally {
      // Hand-offs never wait in silence: review dates, rule changes and lapses (src/stump/handoffs/lapse.ts).
      try { await tickHandoffs(bindings, now) }
      finally {
        try { await pollDueWatches(bindings, now) }
        finally {
          try { await pollDueRulePages(bindings, now) }
          finally {
            try { await snapshotDuePosts(bindings, now) }
            finally {
              try { await pollDueChangelogs(bindings, now) }
              finally {
                try { await expireAuthority(bindings.DB, now) }
                // Attempt counters from past windows only hold storage, and anyone at the sign-in page can add them.
                finally {
                  try { await operatorAuth(bindings).expireLimits() }
                  // Sessions, links and codes that ended long ago go too. The owner key, open invitations and the audit record stay.
                  finally { await expireSignInRows(bindings.DB, () => now) }
                }
              }
            }
          }
        }
      }
    }
  },
  async fetch(request, env, execution) {
    const url = new URL(request.url), path = url.pathname
    if (path === '/review' || path.startsWith(REVIEW_PATH)) return rejectedResponse(request, await reviewPage(request, runtimeBindings(env), url))
    if (path === '/s' || path.startsWith('/s/')) return rejectedResponse(request, await shortLinkResponse(request, path, env.DB))
    // Meta's own signed requests, and the pictures Instagram fetches for a post being made: both carry their proof in the request.
    if (isMetaRequest(path)) return rejectedResponse(request, await metaRequestResponse(request, env, url))
    if (path.startsWith(PICTURE_PATH)) return rejectedResponse(request, await pictureResponse(request, path, runtimeBindings(env)))
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    // The one MCP door and the Agents pages, before app sign-in redirects (Base modules/agent-door/ADOPTING.md).
    if (isAgentDoorPath(path)) {
      const moved = agentsPageRedirect(request)
      if (moved) return moved
      const bounded = await agentDoorRequest(request, path)
      if (bounded instanceof Response) return bounded
      const agent = await handleAgentDoor(env, bounded)
      if (agent) {
        const mcp = path === '/mcp'
        // Let an over-limit upload finish within a bounded discard, so the 413 that names its size and the limit reaches the client.
        const discardLimit = mcp && agent.status === 413 ? 4 * MCP_BODY_BYTES : undefined
        return rejectedResponse(bounded, mcp ? await withProtocolHint(agent) : agent, discardLimit)
      }
    }
    // The owner's import door: venue lists today (src/stump/imports/door.ts).
    const imported = await importDoorResponse(request, env)
    if (imported) return rejectedResponse(request, imported)
    if (['/api/rer/business-settings', '/rer-business-logo', '/rer-business.css'].includes(path)) {
      const settings = await businessSettings(runtimeBindings(env)).handle(request)
      if (settings) return rejectedResponse(request, settings)
    }
    const auth = await authResponse(request, env)
    if (auth) return auth
    const person = await personDoorResponse(request, env)
    if (person) return rejectedResponse(request, person)
    const gate = await appDocumentGate(request, env)
    if (gate) return gate
    // A network's consent screen returns here; the server finishes the connection (src/stump/accounts/callback.ts).
    const consent = await consentCallback(request, env)
    if (consent) return consent
    // Company installs open their public home. Other installs keep the shared Lobby.
    // Local dev serves the saved origin's data at its own port (RER_DEV_ORIGIN).
    const state = await setupStateResponse(request, runtimeBindings(env))
    if (state) return state
    const home = await companyHomeResponse(request, runtimeBindings(env))
    if (home) return home
    const lobby = await lobbyResponse(request, runtimeBindings(env), identity, undefined, request => operatorAuth(runtimeBindings(env)).getSession(request))
    if (lobby) return lobby
    return rejectedResponse(request, await dispatch(request, () => api.fetch(request, env, execution), async () => noTransform(await start.fetch(request))))
  },
}

export default withDemo<Bindings, ExportedHandler<Bindings>>(withFirstRun<Bindings, typeof worker>(worker, {
  content: (firstRun as { content?: FirstRunContent }).content,
  apply: applyFirstRun,
}), { seed: seedStumpDemo })
