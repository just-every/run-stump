// A hand-off's utm_content: the first 8 characters of its id, so the text a
// member copies stays readable; the brief and the recorded post use the same tag.
// Analytics tools, Vane among them, drop a tag value holding seven or more digits
// and dashes in a row because it may be a phone number, so an id never starts with one.
export function handoffId(): string {
  for (;;) {
    const id = crypto.randomUUID()
    if (!/\d{7}/.test(shortContent(id))) return id
  }
}
export const shortContent = (handoffId: string) => handoffId.replace(/-/g, '').slice(0, 8)
