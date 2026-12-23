/**
 * Posts and comments on an Instagram professional account linked to a Page.
 *
 * Sources, read 22 Dec 2026:
 *   https://developers.facebook.com/documentation/instagram-platform/content-publishing
 *   https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media
 *   https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit
 *   https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-media/comments
 */
import { graph, graphId, graphPages, graphPostsSince, metaCount, metaText, metaTime, rowsOf } from './http.ts'
import type { MetaComment, MetaContext, MetaCounts, MetaList, MetaOutcome, MetaPost } from './types.ts'

export type ContainerStatus = 'EXPIRED' | 'ERROR' | 'FINISHED' | 'IN_PROGRESS' | 'PUBLISHED'

/** A container for one picture, or for one picture of a carousel. Instagram fetches the picture from its address now. */
export async function createPictureContainer(ctx: MetaContext, igId: string, input: { imageUrl: string; alt: string | null; caption?: string; carousel?: boolean }): Promise<MetaOutcome<string>> {
  return graphId(ctx, { method: 'POST', path: `${igId}/media`, params: { image_url: input.imageUrl, ...(input.alt ? { alt_text: input.alt } : {}),
    ...(input.carousel ? { is_carousel_item: 'true' } : { caption: input.caption ?? '' }) } })
}

export async function createCarouselContainer(ctx: MetaContext, igId: string, children: string[], caption: string): Promise<MetaOutcome<string>> {
  return graphId(ctx, { method: 'POST', path: `${igId}/media`, params: { media_type: 'CAROUSEL', children: children.join(','), caption } })
}

export async function readContainer(ctx: MetaContext, id: string): Promise<MetaOutcome<{ status: ContainerStatus; detail: string | null }>> {
  const answer = await graph<{ status_code: ContainerStatus; status?: string }>(ctx, { path: id, params: { fields: 'status_code,status' } })
  return answer.ok ? { ok: true, value: { status: answer.value.status_code, detail: metaText(answer.value.status) } } : answer
}

/** Publishes a finished container; answers the media's id. A container publishes once. */
export async function publishContainer(ctx: MetaContext, igId: string, containerId: string): Promise<MetaOutcome<string>> {
  return graphId(ctx, { method: 'POST', path: `${igId}/media_publish`, publishes: true, params: { creation_id: containerId } })
}

/** How many of the account's posts the rolling window holds, and how many it takes. */
export async function readPublishingLimit(ctx: MetaContext, igId: string): Promise<MetaOutcome<{ used: number | null; total: number | null }>> {
  const answer = await graph<{ data?: Array<{ quota_usage?: unknown; config?: { quota_total?: unknown } }> }>(ctx, { path: `${igId}/content_publishing_limit`, params: { fields: 'quota_usage,config' } })
  if (!answer.ok) return answer
  const row = answer.value.data?.[0]
  return { ok: true, value: { used: metaCount(row?.quota_usage), total: metaCount(row?.config?.quota_total) } }
}

const MEDIA_FIELDS = 'id,caption,permalink,timestamp'
interface MediaAnswer { id: string; caption?: string; permalink?: string; timestamp?: string }
const media = (row: MediaAnswer): MetaPost => ({ id: row.id, url: metaText(row.permalink) ?? '', text: metaText(row.caption) ?? '', createdAt: metaTime(row.timestamp) })

export async function readMedia(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaPost>> {
  const answer = await graph<MediaAnswer>(ctx, { path: id, params: { fields: MEDIA_FIELDS } })
  return answer.ok ? { ok: true, value: media(answer.value) } : answer
}

/** The account's posts, newest first: the newest 100, or every one back to `since`. */
export async function recentMedia(ctx: MetaContext, igId: string, since: number | null = null): Promise<MetaList<MetaPost>> {
  const answer = await graphPostsSince<MediaAnswer>(ctx, { path: `${igId}/media`, params: { fields: MEDIA_FIELDS } }, since, row => metaTime(row.timestamp))
  return answer.ok ? { ...answer, value: answer.value.map(media) } : answer
}

export async function readMediaCounts(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaCounts>> {
  const answer = await graph<{ like_count?: unknown; comments_count?: unknown }>(ctx, { path: id, params: { fields: 'like_count,comments_count' } })
  return answer.ok ? { ok: true, value: { likes: metaCount(answer.value.like_count), reposts: null, replies: metaCount(answer.value.comments_count) } } : answer
}

/** What an answer to a comment drew: Instagram counts its likes and gives no count of answers. */
export async function readMediaCommentCounts(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaCounts>> {
  const answer = await graph<{ like_count?: unknown }>(ctx, { path: id, params: { fields: 'like_count' } })
  return answer.ok ? { ok: true, value: { likes: metaCount(answer.value.like_count), reposts: null, replies: null } } : answer
}

interface CommentAnswer { id: string; text?: string; timestamp?: string; username?: string; from?: { id?: string; username?: string }; parent_id?: string; replies?: { data?: CommentAnswer[]; paging?: { next?: string } } }
const comment = (row: CommentAnswer, parentId: string | null): MetaComment => ({ id: row.id, parentId: metaText(row.parent_id) ?? parentId, text: metaText(row.text) ?? '', createdAt: metaTime(row.timestamp),
  authorId: metaText(row.from?.id), authorName: metaText(row.username) ?? metaText(row.from?.username) })
const COMMENT_FIELDS = 'id,text,timestamp,username,from,parent_id'

/** The comments on a post, with the answers under each. */
export async function readMediaComments(ctx: MetaContext, id: string): Promise<MetaList<MetaComment>> {
  const answer = await graphPages<CommentAnswer>(ctx, { path: `${id}/comments`, params: { fields: `${COMMENT_FIELDS},replies{${COMMENT_FIELDS}}`, limit: '50' } }, 5)
  if (!answer.ok) return answer
  const threads = answer.value.map(row => ({ row, answers: rowsOf<CommentAnswer>(row.replies?.data) }))
  return { ok: true, complete: answer.complete && threads.every(({ row, answers }) => answers.whole && !row.replies?.paging?.next),
    value: threads.flatMap(({ row, answers }) => [comment(row, null), ...answers.rows.map(reply => comment(reply, row.id))]) }
}

export async function readCommentReplies(ctx: MetaContext, commentId: string): Promise<MetaList<MetaComment>> {
  const answer = await graphPages<CommentAnswer>(ctx, { path: `${commentId}/replies`, params: { fields: COMMENT_FIELDS, limit: '50' } }, 5)
  return answer.ok ? { ...answer, value: answer.value.map(row => comment(row, commentId)) } : answer
}

export async function answerMediaComment(ctx: MetaContext, commentId: string, text: string): Promise<MetaOutcome<string>> {
  return graphId(ctx, { method: 'POST', path: `${commentId}/replies`, publishes: true, params: { message: text } })
}

export async function readMediaComment(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaComment>> {
  const answer = await graph<CommentAnswer>(ctx, { path: id, params: { fields: COMMENT_FIELDS } })
  return answer.ok ? { ok: true, value: comment(answer.value, null) } : answer
}
