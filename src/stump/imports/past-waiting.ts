interface Known { state: string; words: string | null }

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
