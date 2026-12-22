/**
 * What the setup screen says about the company's own Meta app, which connects
 * both Facebook Pages and Instagram professional accounts.
 *
 * Sources, read 22 Dec 2026:
 *   https://developers.facebook.com/documentation/development/graph-api/overview/access-levels
 *   https://developers.facebook.com/documentation/development/release
 *   https://developers.facebook.com/documentation/instagram-platform/app-review
 *   https://developers.facebook.com/documentation/development/build-and-test/app-modes
 *   https://developers.facebook.com/documentation/development/create-an-app/pages-use-case
 */
import { META_SCOPES } from './oauth.ts'

export const META_HOSTS = ['www.facebook.com', 'graph.facebook.com'] as const
export const META_ACCESS_SOURCE = 'https://developers.facebook.com/documentation/development/graph-api/overview/access-levels'
export const META_MODES_SOURCE = 'https://developers.facebook.com/documentation/development/build-and-test/app-modes'

export function describeMetaApp(input: { facebookCallback: string; instagramCallback: string; dataDeletionUrl: string; deauthorizeUrl: string }) {
  return {
    title: 'Facebook and Instagram (Meta app)',
    steps: [
      'The owner creates an app at developers.facebook.com/apps, connected to the company\'s business portfolio, and adds the use cases for managing a Page and for managing messaging and content on Instagram.',
      'In Facebook Login settings add both redirect URLs shown here exactly as written. Give the Deauthorize callback URL and the Data deletion request URL shown here.',
      'Copy the App ID and App Secret from App settings, Basic, into Stump. One app serves both networks.',
      'Give everyone who will connect an account a role on the app (App roles). Each also needs a role on the Page that lets them create content.',
      `No App Review is needed while only people with a role on the app connect accounts the company owns or manages: Meta gives those apps Standard Access (${META_ACCESS_SOURCE}, read 22 Dec 2026).`,
      `Publish the app before the first real post. Posts made while an app is in development mode are seen only by people with a role on it (${META_MODES_SOURCE}, read 22 Dec 2026). Publishing asks for a privacy policy URL, an icon, a category and a contact email; if the app's Publish page also asks for business verification, the owner completes that with Meta.`,
      'For Instagram, the account is a professional one (business or creator) linked to the Page.',
      'Then connect the Facebook Page and the Instagram account in Accounts, each once.',
      'After the first post, open it while signed out of Facebook to see what the public sees.',
    ],
    callback_urls: [input.facebookCallback, input.instagramCallback],
    data_deletion_url: input.dataDeletionUrl,
    deauthorize_url: input.deauthorizeUrl,
    scopes: [...new Set(Object.values(META_SCOPES).flatMap(scope => [...scope.needed, ...scope.optional]))],
    hosts: [...META_HOSTS],
  }
}

/** Shape check on pasted keys; Meta confirms them at the first connection. */
export function checkMetaAppKeys(keys: { client_id?: unknown; client_secret?: unknown }): { ok: boolean; field?: 'client_id' | 'client_secret'; error?: string } {
  const id = typeof keys.client_id === 'string' ? keys.client_id.trim() : '', secret = typeof keys.client_secret === 'string' ? keys.client_secret.trim() : ''
  if (!/^\d{5,30}$/.test(id)) return { ok: false, field: 'client_id', error: 'Enter the App ID: digits only, from App settings, Basic.' }
  if (!/^[A-Za-z0-9]{16,100}$/.test(secret)) return { ok: false, field: 'client_secret', error: 'Enter the App Secret from App settings, Basic: letters and digits only.' }
  return { ok: true }
}

export const maskMetaAppId = (value: string) => `${'•'.repeat(8)}${value.slice(-4)}`
