import { createCarouselContainer, createPictureContainer, readContainer, type ContainerStatus, type MetaError, type MetaOutcome } from '../lib/meta/index.ts'
import type { MetaAccount } from './meta-post.ts'
import { recordCall } from './parts.ts'
import { pictureAddress } from './post-pictures.ts'
import type { DueItem } from './types.ts'

// An Instagram post is made in two steps: a container is prepared, then
// published. The container is on record before it is published, so after a lost
// answer its own status says whether the post went out (D-5).

const WAIT_MS = 2_000, WAITS = 5

export interface Container { id: string; status: ContainerStatus; detail: string | null }

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const failed = (message: string): MetaError => ({ kind: 'media_refused', message, code: null, subcode: null, mayHaveApplied: false, retryAt: null })

/** The container this item was last prepared in, with its status now; null when there is none or Instagram no longer has it. */
export async function keptContainer({ ctx, api }: MetaAccount, item: DueItem): Promise<MetaOutcome<(Container & { current: boolean }) | null>> {
  const row = await ctx.db.prepare('SELECT container_id,revision FROM stump_meta_containers WHERE item_id=? AND account_id=?').bind(item.id, ctx.account.id).first<{ container_id: string; revision: number }>()
  if (!row) return { ok: true, value: null }
  const read = await readContainer(api, row.container_id)
  if (!read.ok) return read.error.kind === 'not_found' ? { ok: true, value: null } : read
  return { ok: true, value: { id: row.container_id, ...read.value, current: row.revision === item.revision } }
}

async function create({ ctx, api, creds }: MetaAccount, item: DueItem): Promise<MetaOutcome<string>> {
  const caption = item.text ?? '', igId = creds.ig_id!, children: string[] = []
  const container = async (index: number, carousel: boolean) => {
    const picture = item.media[index]!
    await recordCall(ctx, { network: 'instagram', item_id: item.id, act: 'container' })
    return createPictureContainer(api, igId, { imageUrl: await pictureAddress(ctx.env, picture.id, ctx.now()), alt: picture.alt, ...(carousel ? { carousel } : { caption }) })
  }
  if (item.media.length === 1) return container(0, false)
  for (let index = 0; index < item.media.length; index++) {
    const child = await container(index, true)
    if (!child.ok) return child
    children.push(child.value)
  }
  await recordCall(ctx, { network: 'instagram', item_id: item.id, act: 'container' })
  return createCarouselContainer(api, igId, children, caption)
}

/** Prepares the post and waits a short while for Instagram to finish its pictures. */
export async function prepareContainer(account: MetaAccount, item: DueItem, kept: Container | null): Promise<MetaOutcome<Container>> {
  const { ctx, api } = account
  let id = kept?.id
  if (!id) {
    const made = await create(account, item)
    if (!made.ok) return made
    id = made.value
    await ctx.db.prepare(`INSERT INTO stump_meta_containers(item_id,account_id,revision,container_id,created_at) VALUES(?,?,?,?,?)
      ON CONFLICT(item_id,account_id) DO UPDATE SET revision=excluded.revision,container_id=excluded.container_id,created_at=excluded.created_at`)
      .bind(item.id, ctx.account.id, item.revision, id, ctx.now()).run()
  }
  for (let turn = 0; turn < WAITS; turn++) {
    const read = await readContainer(api, id)
    if (!read.ok) return read
    const { status, detail } = read.value
    if (status === 'FINISHED' || status === 'PUBLISHED') return { ok: true, value: { id, status, detail } }
    if (status !== 'IN_PROGRESS') return { ok: false, error: failed(`Instagram could not prepare the post${detail ? ` (${detail})` : ''}. Check each picture opens and is a JPEG, then publish again.`) }
    if (turn < WAITS - 1) await wait(WAIT_MS)
  }
  return { ok: false, error: { ...failed('Instagram is still preparing the pictures.'), kind: 'not_ready' } }
}
