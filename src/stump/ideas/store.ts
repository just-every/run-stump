import { commitEffect, guardedWrite } from '../actions/commit.ts'
import { refuse } from '../actions/refusals.ts'
import type { ActionContext, Args } from '../actions/types.ts'
import { insertItems, mayWrite } from '../drafting/items.ts'
import { readImage, type ImageSummary } from '../drafting/media.ts'
import { prepareItem, prepareMaster } from '../drafting/write.ts'
import { CONTRIBUTORS } from '../people/roles.ts'
import { readPerson } from '../people/store.ts'
import type { Idea, IdeaState } from './model.ts'

type IdeaRow = Omit<Idea, 'links' | 'tags' | 'finding' | 'media' | 'draft'> & {
  links: string; tags: string; media: string
  finding_id: string | null; watch_id: string | null; finding_url: string | null
  draft_kind: 'item' | 'master' | null; draft_id: string | null
}
const SELECT = `SELECT i.id,i.title,i.notes,i.links,i.tags,i.product_id,p.name AS product_name,i.campaign,
  i.owner_id,o.display_name AS owner_name,i.state,i.drop_reason,i.draft_kind,i.draft_id,i.revision,
  f.id AS finding_id,f.watch_id,f.url AS finding_url,
  (SELECT json_group_array(json_object('id',m.id,'name',m.name,'type',m.type,'size',m.size,'alt',m.alt,'sha256',m.sha256) ORDER BY m.created_at,m.id)
    FROM stump_idea_media m WHERE m.idea_id=i.id) AS media
  FROM stump_ideas i LEFT JOIN stump_products p ON p.id=i.product_id
  LEFT JOIN stump_people o ON o.id=i.owner_id LEFT JOIN stump_findings f ON f.id=i.finding_id`

function view(row: IdeaRow): Idea {
  const { draft_kind, draft_id, finding_id, watch_id, finding_url, links, tags, media, ...fields } = row
  return { ...fields, links: JSON.parse(links), tags: JSON.parse(tags), media: JSON.parse(media),
    draft: draft_kind && draft_id ? { kind: draft_kind, id: draft_id } : null,
    finding: finding_id && watch_id && finding_url ? { id: finding_id, watch_id, url: finding_url } : null }
}

export async function readIdea(ctx: ActionContext, id: string) {
  const row = await ctx.db.prepare(`${SELECT} WHERE i.id=?`).bind(id).first<IdeaRow>()
  if (!row) refuse('not_found', { idea_id: id })
  return view(row)
}

export async function listIdeas(args: Args, ctx: ActionContext) {
  const filters: string[] = [], values: string[] = []
  for (const field of ['state', 'product_id', 'campaign', 'owner_id'] as const) {
    if (typeof args[field] === 'string') { filters.push(`i.${field}=?`); values.push(args[field]) }
    if (args[field] === null) filters.push(`i.${field} IS NULL`)
  }
  if (typeof args.tag === 'string') {
    filters.push('EXISTS (SELECT 1 FROM json_each(i.tags) WHERE value=?)')
    values.push(args.tag)
  }
  if (args.active_only === true) filters.push("i.state<>'dropped'")
  const where = filters.length ? ` WHERE ${filters.join(' AND ')}` : ''
  const [rows, total] = await ctx.db.batch([
    ctx.db.prepare(`${SELECT}${where} ORDER BY i.updated_at DESC,i.id LIMIT ? OFFSET ?`).bind(...values, args.limit ?? 30, args.offset ?? 0),
    ctx.db.prepare(`SELECT COUNT(*) AS total FROM stump_ideas i${where}`).bind(...values),
  ])
  return { items: (rows!.results as IdeaRow[]).map(view), total: Number((total!.results[0] as { total: number }).total) }
}

export async function ideaOptions(ctx: ActionContext) {
  const [tags, campaigns, products, owners] = await ctx.db.batch([
    ctx.db.prepare('SELECT DISTINCT tag.value AS value FROM stump_ideas i,json_each(i.tags) tag ORDER BY tag.value'),
    ctx.db.prepare('SELECT DISTINCT campaign AS value FROM stump_ideas WHERE campaign IS NOT NULL ORDER BY campaign'),
    ctx.db.prepare('SELECT id,name FROM stump_products ORDER BY name,id'),
    ctx.db.prepare(`SELECT id,display_name AS name,role,status FROM stump_people
      WHERE status='active' OR id IN (SELECT owner_id FROM stump_ideas) ORDER BY display_name,id`),
  ])
  const values = (result: D1Result) => (result.results as Array<{ value: string }>).map(row => row.value)
  return { tags: values(tags!), campaigns: values(campaigns!),
    products: products!.results, owners: owners!.results }
}

function webLink(value: string): string {
  try {
    const url = new URL(value.trim())
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href
  } catch { /* report the same input error as a disallowed scheme */ }
  return refuse('invalid_arguments', { field: 'links', reason: 'Use an HTTP or HTTPS link without credentials.' })
}

async function details(ctx: ActionContext, args: Args, previous?: Idea, findingTitle?: string) {
  const title = (args.title as string | undefined)?.trim() ?? previous?.title ?? findingTitle
  if (!title) refuse('invalid_arguments', { field: 'title', reason: 'Give the idea a title.' })
  const owner = (args.owner_id as string | undefined) ?? previous?.owner_id ?? ctx.person.id
  const product = args.product_id === undefined ? previous?.product_id ?? null : args.product_id as string | null
  if (!previous || owner !== previous.owner_id) {
    mayWrite(ctx, owner)
    const person = await readPerson(ctx.db, owner)
    if (!person || person.status !== 'active' || !CONTRIBUTORS.includes(person.role)) {
      refuse('invalid_arguments', { field: 'owner_id', reason: 'Choose an active teammate who can draft.' })
    }
  }
  if (product && product !== previous?.product_id && !await ctx.db.prepare('SELECT 1 FROM stump_products WHERE id=?').bind(product).first()) {
    refuse('not_found', { product_id: product })
  }
  return {
    title, owner, product,
    campaign: args.campaign === undefined ? previous?.campaign ?? null : String(args.campaign ?? '').trim() || null,
    notes: (args.notes as string | undefined) ?? previous?.notes ?? '',
    links: args.links === undefined ? previous?.links ?? [] : [...new Set((args.links as string[]).map(webLink))],
    tags: args.tags === undefined ? previous?.tags ?? [] : [...new Set((args.tags as string[]).map(tag => tag.trim()).filter(Boolean))],
  }
}

function history(ctx: ActionContext, id: string, revision: number, from: IdeaState | null, to: IdeaState, reason: string | null, mode: 'create' | 'move' | 'convert') {
  const columns = 'idea_id,revision,from_state,to_state,reason,person_id,agent_id,at'
  // A conversion loses its whole batch if its revision check loses a race.
  const values = mode === 'convert' ? 'VALUES (?,CASE WHEN changes()=1 THEN ? END,?,?,?,?,?,?)'
    : 'SELECT ?,?,?,?,?,?,?,? WHERE changes()=1'
  return ctx.db.prepare(`INSERT INTO stump_idea_history(${columns}) ${values}`)
    .bind(id, revision, from, to, reason, ctx.person.id, ctx.agent?.id ?? null, ctx.now())
}

export const findingTitle = (finding: { title: string | null; url: string }) => (finding.title?.trim() || finding.url).slice(0, 200)

export async function createIdea(args: Args, ctx: ActionContext) {
  const findingId = args.finding_id as string | undefined
  const finding = findingId ? await ctx.db.prepare('SELECT title,url FROM stump_findings WHERE id=?').bind(findingId).first<{ title: string | null; url: string }>() : null
  if (findingId && !finding) refuse('not_found', { finding_id: findingId })
  const entry = await details(ctx, args, undefined, finding ? findingTitle(finding) : undefined)
  const id = crypto.randomUUID(), now = ctx.now()
  const [created] = await commitEffect(ctx, [
    guardedWrite(ctx, `INSERT INTO stump_ideas(id,title,notes,links,tags,product_id,campaign,owner_id,finding_id,created_by,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE (? IS NULL OR EXISTS(SELECT 1 FROM stump_findings WHERE id=?)) AND EXISTS(SELECT 1 FROM stump_people WHERE id=? AND status='active' AND role=?)`, id, entry.title, entry.notes, JSON.stringify(entry.links), JSON.stringify(entry.tags),
      entry.product, entry.campaign, entry.owner, findingId ?? null, ctx.person.id, now, now, findingId ?? null, findingId ?? null, ctx.person.id, ctx.person.role),
    history(ctx, id, 1, null, 'new', null, 'create'),
  ])
  if (!created!.meta.changes) refuse('not_found', { finding_id: findingId })
  ctx.emit('idea.created', `stump://ideas/${id}`)
  return readIdea(ctx, id)
}

async function writable(ctx: ActionContext, args: Args) {
  const idea = await readIdea(ctx, String(args.idea_id))
  mayWrite(ctx, idea.owner_id)
  return idea
}

function editable(idea: Idea) {
  if (idea.state === 'drafted') refuse('invalid_state', { idea_id: idea.id, state: idea.state, reason: 'Open the linked draft to continue editing.' })
}

async function change(ctx: ActionContext, idea: Idea, update: D1PreparedStatement, after: D1PreparedStatement[] = []) {
  const results = await commitEffect(ctx, [update, ...after, ctx.db.prepare(`${SELECT} WHERE i.id=?`).bind(idea.id)])
  const current = results.at(-1)!.results[0] as IdeaRow
  if (!results[0]!.meta.changes) refuse('revision_conflict', { current_revision: current.revision })
  return view(current)
}

export async function editIdea(args: Args, ctx: ActionContext) {
  const idea = await writable(ctx, args)
  editable(idea)
  const entry = await details(ctx, args, idea)
  return change(ctx, idea, ctx.db.prepare(`UPDATE stump_ideas SET title=?,notes=?,links=?,tags=?,product_id=?,campaign=?,owner_id=?,revision=revision+1,updated_at=?
    WHERE id=? AND revision=?`).bind(entry.title, entry.notes, JSON.stringify(entry.links), JSON.stringify(entry.tags), entry.product, entry.campaign,
    entry.owner, ctx.now(), idea.id, idea.revision))
}

export async function moveIdea(args: Args, ctx: ActionContext) {
  const idea = await writable(ctx, args)
  editable(idea)
  const to = args.state as IdeaState
  if (to === 'drafted') refuse('invalid_arguments', { field: 'state', reason: 'Create a draft to move an idea to Drafted.' })
  const reason = to === 'dropped' ? String(args.reason ?? '').trim() : null
  if (reason === '') refuse('invalid_arguments', { field: 'reason', reason: 'Say why the idea was dropped.' })
  if (to === idea.state && reason === idea.drop_reason) return idea
  const updated = await change(ctx, idea, ctx.db.prepare('UPDATE stump_ideas SET state=?,drop_reason=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?')
    .bind(to, reason, ctx.now(), idea.id, idea.revision), [history(ctx, idea.id, idea.revision + 1, idea.state, to, reason, 'move')])
  ctx.emit('idea.moved', `stump://ideas/${idea.id}`, { state: to })
  return updated
}

export async function ideaHistory(ctx: ActionContext, id: string) {
  await readIdea(ctx, id)
  const rows = await ctx.db.prepare('SELECT from_state,to_state,reason,person_id,agent_id,at FROM stump_idea_history WHERE idea_id=? ORDER BY revision').bind(id).all()
  return { items: rows.results }
}

export async function attachImage(args: Args, ctx: ActionContext) {
  const idea = await writable(ctx, args)
  editable(idea)
  const file = await readImage(args.file, args.alt)
  const mediaId = crypto.randomUUID()
  const upload = ctx.db.prepare(`INSERT INTO stump_idea_media(id,idea_id,name,type,size,sha256,bytes,alt,created_by,created_at)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1`).bind(mediaId, idea.id, file.name, file.type, file.size, file.sha256, file.bytes, file.alt, ctx.person.id, ctx.now())
  return change(ctx, idea, ctx.db.prepare('UPDATE stump_ideas SET revision=revision+1,updated_at=? WHERE id=? AND revision=?').bind(ctx.now(), idea.id, idea.revision), [upload])
}

export async function convertIdea(args: Args, ctx: ActionContext) {
  const idea = await writable(ctx, args)
  if (idea.draft) return idea
  if (idea.state === 'dropped') refuse('invalid_state', { idea_id: idea.id, state: idea.state, reason: 'Move the idea back to the board before drafting it.' })

  const { finding } = idea
  const urls = finding ? [webLink(finding.url), ...idea.links] : idea.links
  const sources = [...new Set(urls)].map(url => ({ url }))
  const fields = { text: idea.notes.trim() ? idea.notes : idea.title, product_id: idea.product_id ?? undefined, campaign: idea.campaign ?? undefined }
  const master = args.account_ids ? await prepareMaster(ctx, { ...fields, account_ids: args.account_ids }, sources) : null
  const items = master?.items ?? [await prepareItem(ctx, fields)]
  const kind = master ? 'master' : 'item', id = master?.id ?? items[0]!.id
  const media: D1PreparedStatement[] = []
  for (const item of items) {
    item.sources = sources
    item.campaign = idea.campaign
    item.media = idea.media.map((image): ImageSummary => {
      const mediaId = crypto.randomUUID()
      media.push(ctx.db.prepare(`INSERT INTO stump_media(id,item_id,name,type,size,sha256,bytes,alt,created_by,created_at)
        SELECT ?,?,name,type,size,sha256,bytes,alt,created_by,created_at FROM stump_idea_media WHERE idea_id=? AND id=?`).bind(mediaId, item.id, idea.id, image.id))
      return { ...image, id: mediaId }
    })
  }

  const link = ctx.db.prepare(`UPDATE stump_ideas SET state='drafted',draft_kind=?,draft_id=?,revision=revision+1,updated_at=?
    WHERE id=? AND revision=?`).bind(kind, id, ctx.now(), idea.id, idea.revision)
  const log = history(ctx, idea.id, idea.revision + 1, idea.state, 'drafted', null, 'convert')
  try {
    await insertItems(ctx, items, [link, log, ...(master ? [master.master] : [])], media)
  } catch (error) {
    const current = await writable(ctx, args)
    if (current.draft) return current
    if (current.revision !== idea.revision) refuse('revision_conflict', { current_revision: current.revision })
    throw error
  }
  ctx.emit('idea.drafted', `stump://ideas/${idea.id}`, { draft_id: id, draft_kind: kind })
  return readIdea(ctx, idea.id)
}
