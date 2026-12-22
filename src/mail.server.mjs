import { createMailSender } from './modules/mail/index.mjs'

const disabledSender = Object.freeze({
 async send() {
  return { status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' }
 },
})

export function operatorMail(env) {
 if (env.RER_DEMO === '1' || env.AUTH_LOCAL === 'true') {
  return createMailSender({ provider: 'development', mode: 'development' })
 }
 if (env.MAIL_PROVIDER === 'none') return disabledSender
 if (!env.MAIL_PROVIDER || env.MAIL_PROVIDER === 'development') return undefined
 return {
  async send(message) {
   const sender = createMailSender({ provider: env.MAIL_PROVIDER, mode: 'production', apiKey: env.MAIL_API_KEY, ...(env.MAIL_PROVIDER === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}), ...(env.MAIL_PROVIDER === 'rer' ? { relayUrl: env.MAIL_RELAY_URL } : {}) })
   const result = await sender.send(message)
   // A relay that does not know a message's kind refuses all of it, so nothing went out: it goes again without the kind.
   if (env.MAIL_PROVIDER !== 'rer' || message.kind === undefined || result.code !== 'provider_rejected') return result
   const { kind: _kind, ...plain } = message
   return sender.send(plain)
  },
 }
}
