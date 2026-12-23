/**
 * Posts and comments on a Facebook Page.
 *
 * Sources, read 22 Dec 2026:
 *   https://developers.facebook.com/documentation/pages-api/posts
 *   https://developers.facebook.com/docs/graph-api/reference/page/photos
 *   https://developers.facebook.com/docs/graph-api/reference/page/published_posts
 *   https://developers.facebook.com/docs/graph-api/reference/object/comments
 *   https://developers.facebook.com/documentation/pages-api/comments-mentions
 */
import { metaRefusal } from './errors.ts'
import { graph, graphPages, graphPostsSince, metaCount, metaTime } from './http.ts'
import type { MetaComment, MetaContext, MetaCounts, MetaList, MetaOutcome, MetaPost } from './types.ts'

const POST_FIELDS = 'id,message,created_time,permalink_url,is_published'
interface PostAnswer { id: string; message?: string; created_time?: string; permalink_url?: string; is_published?: boolean }

export const facebookPostUrl = (id: string) => `https://www.facebook.com/${id}`
const post = (row: PostAnswer): MetaPost => ({ id: row.id, url: row.permalink_url || facebookPostUrl(row.id), text: row.message ?? '', createdAt: metaTime(row.created_time) })

export interface PagePicture { name: string; type: string; bytes: Uint8Array; alt: string | null }

/** Keeps one picture at Facebook unpublished, for a post with several. Nothing is public yet. */
export async function uploadPagePhoto(ctx: MetaContext, pageId: string, picture: PagePicture): Promise<MetaOutcome<string>> {
  const answer = await graph<{ id: string }>(ctx, { method: 'POST', path: `${pageId}/photos`, params: { published: 'false', ...(picture.alt ? { alt_text_custom: picture.alt } : {}) },
    file: { field: 'source', name: picture.name, type: picture.type, bytes: picture.bytes } })
  return answer.ok ? { ok: true, value: answer.value.id } : answer
}

/** Publishes one picture with its text; answers the post's id. */
export async function publishPagePhoto(ctx: MetaContext, pageId: string, text: string, picture: PagePicture): Promise<MetaOutcome<string>> {
  const answer = await graph<{ id: string; post_id?: string }>(ctx, { method: 'POST', path: `${pageId}/photos`, publishes: true,
    params: { published: 'true', ...(text ? { caption: text } : {}), ...(picture.alt ? { alt_text_custom: picture.alt } : {}) },
    file: { field: 'source', name: picture.name, type: picture.type, bytes: picture.bytes } })
  return answer.ok ? { ok: true, value: answer.value.post_id ?? `${pageId}_${answer.value.id}` } : answer
}

/** Publishes text, with a link preview or with pictures already uploaded; answers the post's id. */
export async function publishPagePost(ctx: MetaContext, pageId: string, input: { text: string; link?: string; photoIds?: string[] }): Promise<MetaOutcome<string>> {
  const attached = Object.fromEntries((input.photoIds ?? []).map((id, index) => [`attached_media[${index}]`, JSON.stringify({ media_fbid: id })]))
  const answer = await graph<{ id: string }>(ctx, { method: 'POST', path: `${pageId}/feed`, publishes: true, params: { ...(input.text ? { message: input.text } : {}), link: input.link, ...attached } })
  return answer.ok ? { ok: true, value: answer.value.id } : answer
}

export async function readPagePost(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaPost>> {
  const answer = await graph<PostAnswer>(ctx, { path: id, params: { fields: POST_FIELDS } })
  if (!answer.ok) return answer
  if (answer.value.is_published === false) return { ok: false, error: metaRefusal('not_ready', 'Facebook has the post but does not show it as published.') }
  return { ok: true, value: post(answer.value) }
}

/** The Page's published posts, newest first: the newest 100, or every one back to `since`. */
export async function recentPagePosts(ctx: MetaContext, pageId: string, since: number | null = null): Promise<MetaList<MetaPost>> {
  const answer = await graphPostsSince<PostAnswer>(ctx, { path: `${pageId}/published_posts`, params: { fields: POST_FIELDS } }, since, row => metaTime(row.created_time))
  return answer.ok ? { ...answer, value: answer.value.map(post) } : answer
}

export async function readPageCounts(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaCounts>> {
  const total = (value: unknown) => metaCount((value as { summary?: { total_count?: unknown } } | undefined)?.summary?.total_count)
  const answer = await graph<{ reactions?: unknown; comments?: unknown; shares?: { count?: unknown } }>(ctx, { path: id,
    params: { fields: 'reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count),shares' } })
  if (!answer.ok) return answer
  // Facebook leaves shares out when it has none to give; that is not a count of zero.
  return { ok: true, value: { likes: total(answer.value.reactions), reposts: metaCount(answer.value.shares?.count), replies: total(answer.value.comments) } }
}

/** What an answer to a comment drew. A comment has counts of its own and refuses a post's fields; Facebook has no shares of one. */
export async function readPageCommentCounts(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaCounts>> {
  const answer = await graph<{ like_count?: unknown; comment_count?: unknown }>(ctx, { path: id, params: { fields: 'like_count,comment_count' } })
  return answer.ok ? { ok: true, value: { likes: metaCount(answer.value.like_count), reposts: null, replies: metaCount(answer.value.comment_count) } } : answer
}

interface CommentAnswer { id: string; message?: string; created_time?: string; from?: { id?: string; name?: string }; parent?: { id?: string } }
const comment = (row: CommentAnswer): MetaComment => ({ id: row.id, parentId: row.parent?.id ?? null, text: row.message ?? '', createdAt: metaTime(row.created_time),
  authorId: row.from?.id ?? null, authorName: row.from?.name ?? null })
const COMMENT_FIELDS = 'id,message,created_time,from,parent'

/** The comments on a post, answers to comments among them, or on a comment: newest first, so a list too long to read ends at the old ones. */
export async function readPageComments(ctx: MetaContext, id: string): Promise<MetaList<MetaComment>> {
  const answer = await graphPages<CommentAnswer>(ctx, { path: `${id}/comments`, params: { fields: COMMENT_FIELDS, filter: 'stream', order: 'reverse_chronological', limit: '100' } }, 5)
  return answer.ok ? { ...answer, value: answer.value.map(comment) } : answer
}

export async function answerPageComment(ctx: MetaContext, commentId: string, text: string): Promise<MetaOutcome<string>> {
  const answer = await graph<{ id: string }>(ctx, { method: 'POST', path: `${commentId}/comments`, publishes: true, params: { message: text } })
  return answer.ok ? { ok: true, value: answer.value.id } : answer
}

export async function readPageComment(ctx: MetaContext, id: string): Promise<MetaOutcome<MetaComment>> {
  const answer = await graph<CommentAnswer>(ctx, { path: id, params: { fields: COMMENT_FIELDS } })
  return answer.ok ? { ok: true, value: comment(answer.value) } : answer
}
