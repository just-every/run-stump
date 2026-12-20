import { extractUrls, isOwnHost } from '../lib/text/index.ts'
import { contentOf } from './content.ts'
import { SHORT_CODE } from './short.ts'

const shortPath = new RegExp(`^/s/(${SHORT_CODE})$`)

/** A local redirect contributes its code only. Its query cannot override the
 * destination. Direct links must be on a company domain at read-back. */
export function publishedLinks(text: string, origin: string, domains: readonly string[]) {
  const refs = new Set<string>()
  for (const link of extractUrls(text, { extraBareHosts: domains })) {
    const url = URL.parse(link.protocol ? link.url : 'https://' + link.url)
    if (!url || url.username || url.password) continue
    if (url.origin === origin && url.pathname.startsWith('/s/')) {
      const code = shortPath.exec(url.pathname)?.[1]
      if (code) refs.add('/s/' + code)
    } else if (isOwnHost(url.hostname, domains)) {
      const content = contentOf(url)
      if (content) refs.add(content)
    }
  }
  return [...refs]
}
