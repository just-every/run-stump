// The plain words a person reads for the ledger's networks, routes and states.
const NETWORKS: Record<string, string> = {
  bluesky: 'Bluesky', mastodon: 'Mastodon', x: 'X', linkedin: 'LinkedIn', reddit: 'Reddit', hn: 'Hacker News', threads: 'Threads',
  facebook: 'Facebook', instagram: 'Instagram', pinterest: 'Pinterest', tiktok: 'TikTok', youtube: 'YouTube',
}
export function networkName(network: string | null): string {
  if (!network) return ''
  const key = network.toLowerCase()
  return Object.hasOwn(NETWORKS, key) ? NETWORKS[key]! : network
}
export const NETWORK_OPTIONS = Object.keys(NETWORKS)
export const ROUTE_WORDS: Record<string, string> = { published: 'Published', handed_off: 'Handed off', orbit: 'Sent to Orbit', mango: 'Sent to Mango' }
export const STATE_WORDS: Record<string, string> = { posted: 'Posted', failed: 'Failed', uncertain: 'Uncertain', deleted: 'Deleted', removed: 'Removed' }
