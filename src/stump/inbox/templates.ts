import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { inboxItemOn } from './reply.ts'

interface TemplateRow { id: string; name: string; text: string }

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
export async function fillTemplate(ctx: ActionContext, args: Args) {
  const { inbox } = await inboxItemOn(ctx, args)
  const template = await ctx.db.prepare('SELECT id, name, text FROM stump_inbox_saved_replies WHERE id=?').bind(String(args.template_id)).first<TemplateRow>()
  if (!template) refuse('not_found', { template_id: args.template_id })

  let productName = ''
  if (template.text.includes('{{product}}')) {
    if (typeof args.product_id !== 'string') refuse('invalid_arguments', { field: 'product_id', reason: 'Choose a product for this saved reply.' })
    const product = await ctx.db.prepare('SELECT name FROM stump_products WHERE id=?').bind(args.product_id).first<{ name: string }>()
    if (!product) refuse('not_found', { product_id: args.product_id })
    productName = product.name
  }
  const author = inbox.author_name?.trim() || inbox.author_handle || 'there'
  const text = template.text.replace(/\{\{(author|product)\}\}/g, (_, key) => key === 'author' ? author : productName)
  if (text.length > 4000) refuse('invalid_arguments', { field: 'text', reason: 'The filled reply is too long. Use a shorter saved reply.' })
  return { text }
}
