export const CATEGORY_MAX_LENGTH = 80
export const WATCH_QUERY_MAX_LENGTH = 120

export function matchingWatches<T extends { name: string; category: string | null }>(watches: T[], query: string): T[] {
  const term = query.trim().toLowerCase()
  return term ? watches.filter(watch =>
    watch.name.toLowerCase().includes(term) || watch.category?.toLowerCase().includes(term)) : watches
}
