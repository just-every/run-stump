/** The first twenty posts by their words and id. */
export const nameThem = (ids: string[], words: Map<string, string>) => `${ids.slice(0, 20).map(id => `"${words.get(id)}" (${id})`).join(', ')}${ids.length > 20 ? ', …' : ''}`

/** Notes on posts the file still plans that no longer wait in Stump: this import neither brings them back nor holds them. */
export function pastWaiting(ids: string[], items: Map<string, string>, words: Map<string, string>, tool: string): string[] {
  const among = (...states: string[]) => ids.filter(id => states.includes(items.get(id) ?? ''))
  const note = (rows: string[], one: string, many: string) => rows.length ? [`${rows.length === 1 ? `1 ${one}` : `${rows.length} ${many}`}: ${nameThem(rows, words)}.`] : []
  const and = (notes: string[], next: string) => notes.map(text => `${text} ${next}`)
  return [
    ...and(note(among('cancelled'), 'post in this file was discarded in Stump and stays discarded', 'posts in this file were discarded in Stump and stay discarded'), 'To bring one back, give it a new id in the file.'),
    ...and(note(among('posting', 'posted', 'partly_posted'), 'post still planned in this file has already gone out from Stump', 'posts still planned in this file have already gone out from Stump'), `Delete what is left of it in ${tool}, or it goes out twice. If ${tool} plans to post it again on purpose, give that one a new id in the file.`),
    ...and(note(among('scheduled', 'ready'), 'post still planned in this file is also on the schedule here', 'posts still planned in this file are also on the schedule here'), `Delete them in ${tool} or take them off the schedule here, or they go out twice.`),
  ]
}
