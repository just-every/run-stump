/** Where one post of one account is, as every tool that names it gives it: by the network's own id and by its address. */
export function postPlaces(account: string, network: string, networkId: unknown, url: unknown): string[] {
  const places: string[] = [], add = (place: string) => places.push(`${account}|${place}`)
  if (typeof networkId === 'string' && networkId) add(network === 'bluesky' ? networkId.split('/').at(-1)! : networkId)
  if (typeof url === 'string' && URL.canParse(url)) {
    const address = new URL(url), post = network === 'x' ? /\/status(?:es)?\/(\d+)/ : network === 'bluesky' ? /\/post\/([^/]+)/ : null
    add(post?.exec(address.pathname)?.[1] ?? `${address.hostname.toLowerCase().replace(/^www\./, '')}${address.pathname.replace(/\/$/, '')}${address.search}`)
  }
  return places
}
