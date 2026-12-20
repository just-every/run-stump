import { tagValue } from '../lib/text/index.ts'

// Independent of the item, author and copy. A unique index also fences concurrent inserts.
export function newContent() {
  return Array.from(crypto.getRandomValues(new Uint16Array(16)), n => String.fromCharCode(97 + n % 26)).join('')
}

// Older items, including mixed-case inbox IDs, keep the exact slug tagUrl used.
export function itemContent(id: string, label: unknown) {
  return typeof label === 'string' ? label : tagValue(id)
}

// Only an unambiguous exact tag can be joined. An empty string marks a
// checked destination with no usable tag, distinct from an unchecked old row.
export function contentOf(url: URL) {
  const values = [...url.searchParams].filter(([key]) => key.toLowerCase() === 'utm_content')
  const value = url.searchParams.get('utm_content')
  return values.length === 1 && value && /^[a-z0-9_-]{1,120}$/.test(value) ? value : ''
}
