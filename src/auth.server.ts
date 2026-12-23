import { createOwnerMailProofHandler } from '@runeditrun/rer/modules/operator-auth'
import { rejectedResponse } from './base/rejected-response'
import { createDependencies } from './modules/dependencies/index.mjs'
import { createIdpOwnerClaimHandler, createOwnerClaimHandler } from './modules/owner-claim/index.mjs'
import { firstRunResponse } from './base/setup'
import { admitted } from './base/setup-state'
import { fontHead } from './base/font-head'
import { fontDocumentResponse } from './base/font-response'
import { themeFrame } from './base/theme-frame'
import { createOperatorAuth, createAuthHandler, createSignInHandler, AuthError, securityHeaders, type AuthConfig, type AuthHooks } from './modules/operator-auth/index.mjs'
import { operatorMail } from './mail.server.mjs'
import { createBusinessSettings } from './modules/business-settings/index.ts'
import { businessOpenProof } from './modules/owner-claim/business-open.mjs'
import { agentDoorTrust } from './stump/agent-door/trust.ts'
import { IMPORT_DOOR_KEY } from './stump/imports/door-key.ts'
import { invitationHooks } from './stump/people/invite.ts'
import { stumpRolePolicy } from './stump/people/policy.ts'
import branding from './branding.json'
import { postedAddress, rememberSent, stumpSignIn } from './signin-page'
import { createOwnerKeyHandler, OWNER_KEY_PATH, OWNER_KEY_SIGNIN_PATH } from './owner-key.mjs'

// The edition's declared theme (public/rer-theme.css), as Base frames link it.
const theme = { href: '/rer-theme.css', productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings {
 DB: D1Database
 /** Built browser files; hosted deploys run the Worker first (staticAssetResponse). */
 ASSETS?: Fetcher
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_DEPLOY_VERSION?: string
 RER_VERSION?: { id: string }
 IDENTITY_PROVIDER?: string
 AUTH_ORIGIN: string
 AUTH_LOCAL?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_MODELS_SERVICE?: string
 RER_MODELS_KEY?: string
 RER_DEMO?: string
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 OWNER_EMAIL: string
 SESSION_SECRET: string
 INSTALLATION_KEY: string
 INSTALLATION_KEY_PREVIOUS?: string
 SETUP_TOKEN?: string
 MAIL_PROVIDER?: 'none' | 'development' | 'resend' | 'sendgrid' | 'cloudflare' | 'rer'
 MAIL_FROM?: string
 MAIL_API_KEY?: string
 MAIL_ACCOUNT_ID?: string
 /** Run Edit Run's relay (MAIL_PROVIDER=rer): the assigned HTTPS relay address. */
 MAIL_RELAY_URL?: string
 /** Signed Business pairing and owner-claim trust; absent on an independent installation. */
 RER_BUSINESS_TRUST?: string
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 RER_OWNER_CLAIM_APP_ORIGIN?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 /** `off` refuses agents' imports in an app linked to a Business, whatever its owner chose. */
 RER_IMPORT_DOOR?: string
 /** Local runtimes only (.dev.vars): the origin every outbound network request goes to. Build and deploy refuse it. */
 STUMP_NETWORK_EDGE?: string
}

export const runtimeBindings = (env: Bindings): Bindings => env.RER_DEV_ORIGIN && env.AUTH_LOCAL === 'true' ? { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN } : env
const mailIsOff = (env: Bindings) => env.MAIL_PROVIDER === 'none' && env.AUTH_LOCAL !== 'true' && env.RER_DEMO !== '1'
export const authConfig = (env: Bindings): AuthConfig => ({ dependencies: true, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL, SESSION_SECRET: env.SESSION_SECRET, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: mailIsOff(env) ? undefined : env.MAIL_FROM, sessionSeconds: 30 * 86400, branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href } })
export function operatorAuth(env: Bindings, hooks?: AuthHooks) {
 const mailOff = mailIsOff(env)
 const policy = stumpRolePolicy(env.DB)
 // Paired with a Business, its signed Open shows who is here without mail. Half a pairing is refused at the agent door, never at sign-in.
 const trust = env.RER_OWNER_CLAIM_ISSUER && env.RER_OWNER_CLAIM_INSTALLATION_ID && env.RER_OWNER_CLAIM_PUBLIC_KEYS ? agentDoorTrust(env) : null
 const auth = createOperatorAuth({
  ...trust ? { businessOpenProof: businessOpenProof({ db: env.DB, trust, doorKey: IMPORT_DOOR_KEY }) } : {},
  db: env.DB, config: authConfig(env), hooks, businessSettings: businessSettings(env),
  mailSender: operatorMail(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '',
  async rolePolicy(input) {
   const allowed = await policy(input)
   if (allowed && mailOff && input.action === 'operators:invite') throw mailOffError()
   return allowed
  },
 })
 if (!mailOff) return auth
 return {
  ...auth,
  emailSignInAvailable: false,
  requestMagicLink: (...args: Parameters<typeof auth.requestMagicLink>) => refuseDisabledMail(auth.requestMagicLink(...args)),
  requestStepUp: (...args: Parameters<typeof auth.requestStepUp>) => refuseDisabledMail(auth.requestStepUp(...args)),
 }
}

const mailOffError = () => new AuthError('mail_off', 409)

async function refuseDisabledMail<T>(send: Promise<T>): Promise<T> {
 try { return await send }
 catch (error) {
  if (error instanceof AuthError && error.code === 'mail_unavailable') throw mailOffError()
  throw error
 }
}

// Signed Business settings: the owner binding and team roster a paired installation receives.
export function businessSettings(env: Bindings) {
 const auth = createOperatorAuth({ db: env.DB, config: authConfig(env), mailSender: operatorMail(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '' })
 return createBusinessSettings({ db: env.DB, trust: env.RER_BUSINESS_TRUST, business: { settings: 1, values: ['display_name', 'owner_name', 'brand_color', 'logo', 'timezone'], team: { roles: { admin: 'admin', member: 'member' } } }, team: auth.businessTeam })
}

const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' }
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
async function html(body: string) {
 const frame = await themeFrame(theme)
 return new Response(`<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(branding.name)}</title>${fontHead}${frame.head}</head><body><main>${frame.brand}${body}</main></body></html>`, { headers: { ...privateHeaders, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; ${frame.policy}` } })
}

const ownerMailProof = createOwnerMailProofHandler((env: Bindings) => ({
 db: env.DB,
 config: authConfig(env),
 mailSender: operatorMail(env),
 mailProofDeployment: env,
}))

// The owner key (Base): the signed-in owner makes it at /auth/owner-key and signs in with it at /auth/owner-key/signin,
// with mail off and no rer signin link. It completes through the same owner grant /auth/owner-signin consumes.
async function ownerKeyResponse(request: Request, env: Bindings): Promise<Response | null> {
 const path = new URL(request.url).pathname
 if (path !== OWNER_KEY_PATH && path !== OWNER_KEY_SIGNIN_PATH) return null
 const auth = operatorAuth(env)
 const handler = createOwnerKeyHandler({ db: env.DB, config: { origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', branding: { ...auth.presentation } },
  async owner(request) { const session = await auth.getSession(request); return session?.operator.role === 'owner' && session.operator.status === 'active' ? session.operator.id : null },
  async signIn(request, token) {
   const done = await auth.confirmOwnerSignIn!(request, { token })
   return new Response(null, { status: 303, headers: { ...securityHeaders(), 'set-cookie': done.cookie, location: done.returnTo } })
  } })
 try { return await handler(request) }
 catch (error) {
  if (error instanceof AuthError) return Response.json({ error: error.code }, { status: error.status, headers: securityHeaders() })
  throw error
 }
}

async function handleAuthResponse(request: Request, original: Bindings): Promise<Response | null> {
 const env = runtimeBindings(original)
 const proof = await ownerMailProof(request, env)
 if (proof) return proof
 const url = new URL(request.url)
 // A signed owner claim when its keys are configured (the hosted demo start); a missing part fails closed.
 // Built only for the claim route: a missing part throws, which must not reach every other request. The owner reads the claim before pressing Claim.
 if (url.pathname === '/auth/owner-claim' && env.RER_OWNER_CLAIM_PUBLIC_KEYS) {
  const signed = await createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env), clientIp: req => req.headers.get('CF-Connecting-IP') ?? '', issuer: env.RER_OWNER_CLAIM_ISSUER ?? '', installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID ?? '', appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL, publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS), reviewBeforeClaim: true })(request)
  if (signed) return signed
 }
 if (url.pathname.startsWith('/.well-known/rer-') || url.pathname.startsWith('/auth/dependencies/')) {
  const linked = await createDependencies({ db: env.DB, INSTALLATION_KEY: env.INSTALLATION_KEY, INSTALLATION_KEY_PREVIOUS: env.INSTALLATION_KEY_PREVIOUS, origin: env.AUTH_ORIGIN, name: branding.name, provider: env.IDENTITY_PROVIDER, local: env.AUTH_LOCAL === 'true', auth: operatorAuth(env), claimOwner: token => createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:()=>request.headers.get('CF-Connecting-IP')??''})(new Request(env.AUTH_ORIGIN+'/auth/owner-claim',{method:'POST',headers:{Host:new URL(env.AUTH_ORIGIN).host,Origin:env.AUTH_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({token})})) }).handle(request)
  if (linked) return linked
 }
 if (url.pathname === '/auth/owner-claim') return createIdpOwnerClaimHandler({db:env.DB,authConfig:authConfig(env),clientIp:req=>req.headers.get('CF-Connecting-IP')??''})(request)
 const keyed = await ownerKeyResponse(request, env)
 if (keyed) return fontDocumentResponse(keyed)
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  const page = await createSignInHandler(operatorAuth(env), {
   defaultReturnTo: '/setup',
  })(request)
  if (page) return fontDocumentResponse(await stumpSignIn(request, page, mailIsOff(env)))
 }
 if (url.pathname.startsWith('/auth/')) {
  const email = await postedAddress(request)
  const auth = operatorAuth(env, url.pathname === '/auth/invite' ? invitationHooks() : undefined)
  return fontDocumentResponse(rememberSent(await createAuthHandler(auth)(request), email, request))
 }
 if (url.pathname === '/setup' || url.pathname === '/app' || url.pathname.startsWith('/app/')) {
  const auth = operatorAuth(env)
  let companyReady = false
  if (env.RER_DEMO !== '1' && admitted(request, env.AUTH_ORIGIN)) {
   try {
    // The installed home is the company setup receipt. The desk still checks
    // the session and team membership through its usual document and API gates.
    companyReady = await env.DB.prepare(`SELECT 1 FROM stump_company_home WHERE id=1
     AND EXISTS (SELECT 1 FROM oa_bootstrap WHERE singleton=1)`).first() !== null
    if (companyReady && url.pathname !== '/setup') return null
    if (companyReady && (request.method === 'GET' || request.method === 'HEAD')) {
     const session = await auth.getSession(request)
     const location = session ? '/app' : '/signin?returnTo=%2Fsetup'
     return new Response(null, { status: 303, headers: { ...privateHeaders, location } })
    }
   } catch {
    return Response.json({ error: 'setup_unavailable' }, { status: 503, headers: privateHeaders })
   }
  }
  const setup = await firstRunResponse(request, env, auth, { theme })
  // Manual confirmation on an unconfigured desk still opens Stump's own setup steps.
  if (!companyReady && setup && request.method === 'POST' && url.pathname === '/setup' && setup.status === 303 && setup.headers.get('location') === '/app') {
   const headers = new Headers(setup.headers); headers.set('location', '/app/setup')
   return new Response(null, { status: 303, headers })
  }
  if (setup) return setup
 }
 return null
}

export async function authResponse(request: Request, original: Bindings): Promise<Response | null> {
 const response = await handleAuthResponse(request, original)
 return response ? rejectedResponse(request, response) : null
}
