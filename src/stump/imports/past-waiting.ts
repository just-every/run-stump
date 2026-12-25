interface Known { state: string; words: string | null; network: string; account_id: string | null; handle: string | null }

/** Notes on posts the file still plans that no longer wait for it in Stump: this import neither brings them back nor holds them. */
export function pastWaiting(ids: string[], items: ReadonlyMap<string, Known>, tool: string): string[] {
  const name = (rows: string[]) => `${rows.slice(0, 20).map(id => `"${items.get(id)!.words ?? ''}" (${id})`).join(', ')}${rows.length > 20 ? ', …' : ''}`
  const note = (states: string[], one: string, many: string, next: string) => {
    const rows = ids.filter(id => states.includes(items.get(id)?.state ?? ''))
    return rows.length ? [`${rows.length === 1 ? `1 ${one}` : `${rows.length} ${many}`}: ${name(rows)}. ${next}`] : []
  }
  return [
    ...note(['cancelled'], 'post in this file was discarded in Stump and stays discarded', 'posts in this file were discarded in Stump and stay discarded', 'To bring one back, give it a new id in the file.'),
    ...note(['posting', 'posted', 'partly_posted'], 'post still planned in this file has already gone out from Stump', 'posts still planned in this file have already gone out from Stump', `Delete what is left of it in ${tool}, or it goes out twice. If ${tool} plans to post it again on purpose, give that one a new id in the file.`),
    ...note(['scheduled', 'ready'], 'post still planned in this file is also on the schedule here', 'posts still planned in this file are also on the schedule here', `Delete them in ${tool} or take them off the schedule here, or they go out twice.`),
  ]
}

/** How much of a post's words tells it from another: what is kept of each post Stump holds. */
export const OPENING = 60
const HERE = ['paused', 'ready', 'scheduled', 'posting', 'posted', 'partly_posted']

/** Notes on posts the old tool plans under an id Stump does not know, with the words of a post it sends or has sent itself from the same account: somebody planned that one there again. `listed` are the posts here the file still plans under their own id. */
export function plannedAgain(fresh: Array<{ words: string; network: string; account_id: string | null; handle: string | null; at: string | null }>, listed: ReadonlySet<string>, items: ReadonlyMap<string, Known>, tool: string): string[] {
  // Two shops of one company can say the same: only a post for the same account is that post again, by its id or, where a file gives the account another id, by its name.
  const keys = ({ account_id, network, handle, words }: Omit<Known, 'state'>) => [account_id, handle && `${network}|${handle.replace(/^@/, '').toLowerCase()}`].filter(Boolean).map(account => `${account}|${[...words ?? ''].slice(0, OPENING).join('')}`)
  const here = new Map([...items].filter(([id, item]) => item.words && !listed.has(id) && HERE.includes(item.state)).flatMap(([id, item]) => keys(item).map(key => [key, { id, state: item.state }] as const)))
  const again = fresh.flatMap(post => { const found = keys(post).map(key => here.get(key)).find(Boolean); return found ? [{ ...post, ...found }] : [] })
  if (!again.length) return []
  const names = again.slice(0, 20).map(post => `"${[...post.words].slice(0, OPENING).join('')}" (${post.network}${post.at ? `, ${post.at}` : ''}; here ${post.id}, ${post.state.replace(/_/g, ' ')})`).join('; ')
  return [`${tool} plans ${again.length === 1 ? '1 new post' : `${again.length} new posts`} with the words of a post Stump already has: ${names}${again.length > 20 ? '; and more' : ''}. Somebody planned ${again.length === 1 ? 'it' : 'them'} there again. Delete ${again.length === 1 ? 'it' : 'them'} in ${tool} now, or ${again.length === 1 ? 'it goes' : 'they go'} out twice.`]
}
