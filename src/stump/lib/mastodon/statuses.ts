// Post, read back, delete and find statuses.
//
// Sources: https://docs.joinmastodon.org/methods/statuses/
//   POST /api/v1/statuses: status, media_ids[], poll[options][], poll[expires_in], poll[multiple],
//     poll[hide_totals], in_reply_to_id, sensitive, spoiler_text, visibility, language;
//     Idempotency-Key header (kept for up to one hour).
//   GET /api/v1/statuses/:id, GET /api/v1/statuses/:id/source (exact text, 3.5+),
//   DELETE /api/v1/statuses/:id (delete_media).
//   GET /api/v1/accounts/:id/statuses: https://docs.joinmastodon.org/methods/accounts/
//   Poll entity: https://docs.joinmastodon.org/entities/Poll/

import { fail, invalidResponse, ok, type Result } from './errors.ts';
import { bearer, formBody, send, type HttpDeps } from './http.ts';
import { htmlToText, shortMentions } from './text.ts';
import type { PostedPoll, PostedStatus, StatusDraft, StatusReadBack } from './types.ts';

export function parsePoll(v: unknown): PostedPoll | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  if (typeof p.id !== 'string' || !Array.isArray(p.options)) return null;
  return {
    id: p.id,
    expiresAt: typeof p.expires_at === 'string' ? p.expires_at : null,
    expired: p.expired === true,
    multiple: p.multiple === true,
    options: (p.options as unknown[]).map((o) => {
      const oo = (o ?? {}) as Record<string, unknown>;
      return { title: typeof oo.title === 'string' ? oo.title : '', votesCount: typeof oo.votes_count === 'number' ? oo.votes_count : null };
    }),
  };
}

/** An address a person can open: what an instance names is linked from the ledger. */
const webAddress = (v: unknown): string | null => (typeof v === 'string' && v.length <= 2048 && /^https?:\/\//i.test(v) ? v : null);

export function parseStatus(json: unknown): PostedStatus | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as Record<string, unknown>;
  if (typeof j.id !== 'string' || typeof j.uri !== 'string' || typeof j.created_at !== 'string') return null;
  const url = webAddress(j.url) ?? webAddress(j.uri);
  if (!url) return null;
  const account = j.account && typeof j.account === 'object' ? (j.account as Record<string, unknown>) : null;
  const media = Array.isArray(j.media_attachments) ? (j.media_attachments as unknown[]) : [];
  return {
    id: j.id,
    uri: j.uri,
    url,
    createdAt: j.created_at,
    visibility: typeof j.visibility === 'string' ? j.visibility.slice(0, 40) : null,
    spoilerText: typeof j.spoiler_text === 'string' ? j.spoiler_text : '',
    sensitive: j.sensitive === true,
    inReplyToId: typeof j.in_reply_to_id === 'string' ? j.in_reply_to_id : null,
    language: typeof j.language === 'string' ? j.language : null,
    contentHtml: typeof j.content === 'string' ? j.content : '',
    media: media.map((m) => {
      const mm = (m ?? {}) as Record<string, unknown>;
      return {
        id: String(mm.id ?? ''),
        type: typeof mm.type === 'string' ? mm.type : 'unknown',
        url: typeof mm.url === 'string' ? mm.url : null,
        description: typeof mm.description === 'string' ? mm.description : null,
      };
    }),
    poll: parsePoll(j.poll),
    accountId: typeof account?.id === 'string' ? account.id : null,
    accountFollowers: typeof account?.followers_count === 'number' ? account.followers_count : null,
  };
}

export async function postStatus(
  deps: HttpDeps,
  origin: string,
  token: string,
  draft: StatusDraft,
  idempotencyKey: string,
): Promise<Result<PostedStatus>> {
  if (idempotencyKey.trim() === '') throw new TypeError('postStatus needs an idempotency key');
  const fields: Array<[string, string]> = [['status', draft.text]];
  if (draft.spoilerText) fields.push(['spoiler_text', draft.spoilerText]);
  if (draft.visibility) fields.push(['visibility', draft.visibility]);
  if (draft.sensitive !== undefined) fields.push(['sensitive', String(draft.sensitive)]);
  if (draft.language) fields.push(['language', draft.language]);
  if (draft.inReplyToId) fields.push(['in_reply_to_id', draft.inReplyToId]);
  for (const id of draft.mediaIds ?? []) fields.push(['media_ids[]', id]);
  if (draft.poll) {
    for (const o of draft.poll.options) fields.push(['poll[options][]', o]);
    fields.push(['poll[expires_in]', String(draft.poll.expiresInSeconds)]);
    if (draft.poll.multiple !== undefined) fields.push(['poll[multiple]', String(draft.poll.multiple)]);
    if (draft.poll.hideTotals !== undefined) fields.push(['poll[hide_totals]', String(draft.poll.hideTotals)]);
  }
  const res = await send(deps, {
    method: 'POST',
    url: `${origin}/api/v1/statuses`,
    headers: { ...bearer(token), 'idempotency-key': idempotencyKey, accept: 'application/json' },
    body: formBody(fields),
    write: true,
  });
  if (!res.ok) return fail(res.error);
  const status = parseStatus(res.value.json);
  if (!status) {
    // 2xx without a status (for example a scheduled status) is not a posted status.
    return fail({ kind: 'invalid_response', code: 'not_a_status', status: res.value.status, message: 'The instance answered 2xx without a status', outcomeUnknown: true });
  }
  return ok(status, res.rate);
}

export async function getStatus(deps: HttpDeps, origin: string, token: string | null, id: string): Promise<Result<PostedStatus>> {
  const res = await send(deps, { method: 'GET', url: `${origin}/api/v1/statuses/${encodeURIComponent(id)}`, headers: { ...(token ? bearer(token) : {}), accept: 'application/json' }, write: false });
  if (!res.ok) return fail(res.error);
  const status = parseStatus(res.value.json);
  if (!status) return invalidResponse('Status answer is missing id, uri or created_at', res.value.status);
  return ok(status, res.rate);
}

/**
 * The id on this instance of a status at another instance's URL, through GET /api/v2/search with
 * resolve=true (https://docs.joinmastodon.org/methods/search/); null when the instance finds none.
 */
export async function searchStatus(deps: HttpDeps, origin: string, token: string, url: string): Promise<Result<string | null>> {
  const q = new URLSearchParams({ q: url, resolve: 'true', type: 'statuses', limit: '1' });
  const res = await send(deps, { method: 'GET', url: `${origin}/api/v2/search?${q.toString()}`, headers: { ...bearer(token), accept: 'application/json' }, write: false });
  if (!res.ok) return fail(res.error);
  const statuses = (res.value.json as { statuses?: unknown } | null)?.statuses;
  if (!Array.isArray(statuses)) return invalidResponse('Search answered without a statuses list', res.value.status);
  const found = (statuses[0] ?? {}) as { id?: unknown; url?: unknown; uri?: unknown; content?: unknown };
  // Some servers answer an address they cannot fetch with a post that only mentions it.
  const page = (address: unknown): string => String(address).replace(/[?#].*$/, '').replace(/\/+$/, '');
  const mentions = page(found.url) !== page(url) && page(found.uri) !== page(url) && String(found.content).replace(/&amp;/g, '&').includes(url);
  return ok(typeof found.id === 'string' && found.id && !mentions ? found.id : null, res.rate);
}

/**
 * The status id a web address or URI ends with, or null. Ids are strings, and servers that speak Mastodon's API choose
 * their own (https://docs.joinmastodon.org/entities/Status/#id): Mastodon's are numbers (/@user/123), GoToSocial's are
 * ULIDs (/@user/statuses/01H…).
 */
export const statusIdIn = (url: URL): string | null => /\/(\d+|[0-9A-HJKMNP-TV-Z]{26})\/?$/.exec(url.pathname)?.[1] ?? null;

/** Exact posted text and content warning, as typed. Needs read:statuses. */
export async function getStatusSource(deps: HttpDeps, origin: string, token: string, id: string): Promise<Result<{ text: string; spoilerText: string }>> {
  const res = await send(deps, { method: 'GET', url: `${origin}/api/v1/statuses/${encodeURIComponent(id)}/source`, headers: { ...bearer(token), accept: 'application/json' }, write: false });
  if (!res.ok) return fail(res.error);
  const j = res.value.json as Record<string, unknown>;
  if (typeof j.text !== 'string') return invalidResponse('Status source answered without text', res.value.status);
  return ok({ text: j.text, spoilerText: typeof j.spoiler_text === 'string' ? j.spoiler_text : '' }, res.rate);
}

/** Reads a status back with its exact source text, for the ledger and for delivery checks. */
export async function readBack(deps: HttpDeps, origin: string, token: string, id: string): Promise<Result<StatusReadBack>> {
  const status = await getStatus(deps, origin, token, id);
  if (!status.ok) return status;
  const source = await getStatusSource(deps, origin, token, id);
  let sourceText: string | null = null;
  if (source.ok) sourceText = source.value.text;
  else if (source.error.kind !== 'not_found') return fail(source.error); // 404 = instance without a source endpoint
  return ok({ ...status.value, sourceText, plainText: htmlToText(status.value.contentHtml) }, status.rate);
}

export async function deleteStatus(deps: HttpDeps, origin: string, token: string, id: string): Promise<Result<{ alreadyGone: boolean; text: string | null }>> {
  const res = await send(deps, { method: 'DELETE', url: `${origin}/api/v1/statuses/${encodeURIComponent(id)}?delete_media=true`, headers: { ...bearer(token), accept: 'application/json' }, write: true });
  if (!res.ok) {
    // 404 after an earlier delete or a lost answer: the status is not there.
    if (res.error.kind === 'not_found') return ok({ alreadyGone: true, text: null });
    return fail(res.error);
  }
  const j = res.value.json as Record<string, unknown>;
  return ok({ alreadyGone: false, text: typeof j.text === 'string' ? j.text : null }, res.rate);
}

/** Instances normalise line endings and trim the ends of a status. */
function sameText(a: string, b: string): boolean {
  const n = (s: string): string => s.replace(/\r\n?/g, '\n').trim();
  return n(a) === n(b);
}

/**
 * Whether a status is this text, where all there is to go by is how its instance shows it: with its own marks and spaces,
 * and mentions without their server. 'unsure' when both begin alike and then differ, as a shortened link makes them.
 */
function shownAs(shown: string, text: string): 'same' | 'unsure' | 'other' {
  const words = (s: string): string => shortMentions(s).replace(/[^\p{L}\p{N}]+/gu, '') || s.trim();
  const a = words(shown), b = words(text);
  return a === b ? 'same' : a.slice(0, 20) === b.slice(0, 20) ? 'unsure' : 'other';
}

export interface FindCriteria {
  accountId: string;
  text: string;
  spoilerText?: string;
  inReplyToId?: string | null;
  /** Only statuses created at or after this time (epoch ms) are candidates. */
  sinceMs: number;
  /** Statuses already on record, which are not the one looked for. */
  known?: string[];
}

export interface FoundStatuses {
  /** The statuses with this text, oldest first. */
  matches: PostedStatus[];
  /**
   * False when the look could not see every candidate as it was posted: more posts than it reads, one it cannot read, one
   * edited since, one only its rendered form shows, or one with these words and another warning or a slightly earlier time.
   */
  complete: boolean;
}

/** Statuses one page returns (the most Mastodon gives), and how many pages one look reads. */
const PAGE = 40;
const PAGES = 3;
/** How far an instance's clock may run behind: a status with the same words this long before sinceMs may be the one looked for. */
const CLOCK_MS = 60 * 60_000;

/** One page of the account's own statuses, newest first and without boosts. A status that cannot be read is null. */
async function statusPage(deps: HttpDeps, origin: string, token: string, accountId: string, before: string | null): Promise<Result<Array<{ status: PostedStatus | null; edited: boolean }>>> {
  const q = new URLSearchParams({ limit: String(PAGE), exclude_reblogs: 'true', ...(before ? { max_id: before } : {}) });
  const res = await send(deps, { method: 'GET', url: `${origin}/api/v1/accounts/${encodeURIComponent(accountId)}/statuses?${q.toString()}`, headers: { ...bearer(token), accept: 'application/json' }, write: false });
  if (!res.ok) return fail(res.error);
  if (!Array.isArray(res.value.json)) return invalidResponse('Account statuses answered with something other than a list', res.value.status);
  return ok((res.value.json as unknown[]).map((raw) => ({ status: parseStatus(raw), edited: (raw as { edited_at?: unknown } | null)?.edited_at != null })));
}

/** The account's own statuses since a time, as the instance shows them. */
export async function recentStatuses(deps: HttpDeps, origin: string, token: string, accountId: string, sinceMs: number): Promise<Result<{ statuses: PostedStatus[]; complete: boolean }>> {
  const statuses: PostedStatus[] = [];
  let unread = false, before: string | null = null;
  for (let page = 0; page < PAGES; page++) {
    const res = await statusPage(deps, origin, token, accountId, before);
    if (!res.ok) return res;
    const read = res.value.flatMap(({ status }) => status ?? []);
    unread ||= read.length < res.value.length;
    statuses.push(...read.filter((status) => Date.parse(status.createdAt) >= sinceMs));
    const oldest = read.at(-1);
    if (!oldest || Date.parse(oldest.createdAt) < sinceMs) return ok({ statuses, complete: !unread });
    before = oldest.id;
  }
  return ok({ statuses, complete: false });
}

/**
 * Looks for a status the account already posted with this exact text, for the case where the
 * answer to a post was lost and the idempotency key is no longer remembered (it is kept one hour,
 * and some servers keep none). Candidates are the account's statuses created since sinceMs; each is
 * compared on its exact source text, content warning and reply parent.
 */
export async function findPostedStatuses(deps: HttpDeps, origin: string, token: string, c: FindCriteria): Promise<Result<FoundStatuses>> {
  const matches: PostedStatus[] = [];
  let unsure = false, before: string | null = null;
  for (let page = 0; page < PAGES; page++) {
    const res = await statusPage(deps, origin, token, c.accountId, before);
    if (!res.ok) return res;
    const statuses = res.value.flatMap(({ status, edited }) => {
      // One that cannot be read may be the one looked for.
      unsure ||= !status;
      return status ? [{ status, edited }] : [];
    });
    for (const { status, edited: changed } of statuses) {
      const at = Date.parse(status.createdAt);
      if (at < c.sinceMs - CLOCK_MS || c.known?.includes(status.id)) continue;
      // An instance clears in_reply_to_id once the status answered is deleted, so a reply without one may be this reply.
      if (c.inReplyToId !== undefined && status.inReplyToId !== null && status.inReplyToId !== c.inReplyToId) continue;
      if (at < c.sinceMs) { unsure ||= shownAs(htmlToText(status.contentHtml), c.text) === 'same'; continue; }
      if (status.spoilerText === (c.spoilerText ?? '')) {
        const src = await getStatusSource(deps, origin, token, status.id);
        if (!src.ok && src.error.kind !== 'not_found') return fail(src.error);
        // 404 = instance without a source endpoint. Some give the source with their own marks and spaces.
        const shown = shownAs(src.ok ? src.value.text : htmlToText(status.contentHtml), c.text);
        if (shown === 'same' || (src.ok && sameText(src.value.text, c.text))) { matches.unshift(status); continue; }
        unsure ||= shown === 'unsure' && !src.ok;
      } else unsure ||= shownAs(htmlToText(status.contentHtml), c.text) === 'same';
      unsure ||= changed;
    }
    const oldest = statuses.at(-1)?.status;
    // An empty page is the end of the account's posts: a page can hold fewer than asked and still have more behind it.
    if (!oldest || Date.parse(oldest.createdAt) < c.sinceMs - CLOCK_MS) return ok({ matches, complete: !unsure });
    before = oldest.id;
  }
  return ok({ matches, complete: false });
}
