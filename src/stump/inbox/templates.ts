import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import type { InboxRow } from './store.ts'

interface TemplateRow { id: string; name: string; text: string }

type Author = Pick<InboxRow, 'author_name' | 'author_handle'>
const authorName = (inbox: Author) => inbox.author_name?.trim() || inbox.author_handle || 'there'
const render = (text: string, author: string, product: string) =>
  text.replace(/\{\{(author|product)\}\}/g, (_, key) => key === 'author' ? author : product)

/** Changes to case, punctuation or spacing alone do not personalise a reply. */
export const replyWording = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim()

/** Compare two stored template references, including copies saved under another name. */
export const sameTemplate = (earlier: string, current: string) => `(${earlier}=${current} OR
  (SELECT text FROM stump_inbox_saved_replies WHERE id=${earlier})=(SELECT text FROM stump_inbox_saved_replies WHERE id=${current}))`

/** Recognise filled wording for either door, even when the caller only sends the text. */
export async function matchingTemplate(db: D1Database, accountId: string, replyUrl: string, text: string, products: readonly { name: string }[]) {
  const inbox = await db.prepare('SELECT author_name,author_handle FROM stump_inbox_items WHERE account_id=? AND url=?')
    .bind(accountId, replyUrl).first<Author>()
  if (!inbox) return null
  const { results } = await db.prepare('SELECT id,text FROM stump_inbox_saved_replies ORDER BY id').all<Pick<TemplateRow, 'id' | 'text'>>()
  const author = authorName(inbox), wording = replyWording(text)
  for (const template of results) {
    const matches = (name: string) => replyWording(render(template.text, author, name)) === wording
    if (template.text.includes('{{product}}') ? products.some(product => matches(product.name)) : matches('')) return template.id
  }
  return null
}

function templateView(row: TemplateRow) {
  return { ...row, requires_product: row.text.includes('{{product}}') }
}

export async function listTemplates(db: D1Database) {
  const { results } = await db.prepare('SELECT id, name, text FROM stump_inbox_saved_replies ORDER BY name COLLATE NOCASE, id').all<TemplateRow>()
  return { items: results.map(templateView), total: results.length }
}

export async function saveTemplate(ctx: ActionContext, args: Args) {
  const name = String(args.name).trim(), text = String(args.text).trim()
  if (!name) refuse('invalid_arguments', { field: 'name', reason: 'Name the saved reply.' })
  if (!text) refuse('invalid_arguments', { field: 'text', reason: 'Write the saved reply.' })
  const id = crypto.randomUUID()
  await ctx.db.prepare('INSERT INTO stump_inbox_saved_replies (id, name, text) VALUES (?, ?, ?)').bind(id, name, text).run()
  ctx.emit('inbox.template_saved', `stump://inbox/templates/${id}`)
  return templateView({ id, name, text })
}

/** Fill the template for one inbox item. The caller can edit the returned text before sending. */
export async function fillTemplate(db: D1Database, inbox: InboxRow, args: Args) {
  const template = await db.prepare('SELECT text FROM stump_inbox_saved_replies WHERE id=?').bind(String(args.template_id)).first<Pick<TemplateRow, 'text'>>()
  if (!template) refuse('not_found', { template_id: args.template_id })

  let productName = ''
  if (template.text.includes('{{product}}')) {
    if (typeof args.product_id !== 'string') refuse('invalid_arguments', { field: 'product_id', reason: 'Choose a product for this saved reply.' })
    const product = await db.prepare('SELECT name FROM stump_products WHERE id=?').bind(args.product_id).first<{ name: string }>()
    if (!product) refuse('not_found', { product_id: args.product_id })
    productName = product.name
  }
  const text = render(template.text, authorName(inbox), productName)
  if (text.length > 4000) refuse('invalid_arguments', { field: 'text', reason: 'The filled reply is too long. Use a shorter saved reply.' })
  return { text }
}
