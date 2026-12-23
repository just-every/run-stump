// Reader for what Buffer gives an ordinary customer today: the answers of its
// GraphQL API, asked with the owner's own key and saved as they came,
//   { format: 'buffer-graphql', answers: [ { data: { channels } }, { data: { posts } }, ... ] }
// (a bare list of answers reads the same). Buffer has no export file for its
// queue, and the v1 bundle ./buffer.ts reads needs a developer app.
//
// Shapes, read 22 December 2026:
//   https://developers.buffer.com/reference.md             Channel, Post, PostMetric, assets and metadata
//   https://developers.buffer.com/guides/pagination.md     edges, node, pageInfo
//   https://support.buffer.com/articles/what-is-buffers-api-GtIYIQilz5    who can create a key
// Targets keep the ids ./buffer.ts gives them, so a post keeps its identity
// whichever file named it, and a post that has gone out since is known as the
// one that was queued.
import type { ImportLimits, ImportRow, ImportWarning, JsonObject, ParsedBuffer, RejectedRow } from './types.ts';
import { DEFAULT_LIMITS, ImportInputError } from './types.ts';
import { BUFFER_NETWORKS, channelTargetId, draftTargetId, queuedTargetId, sentTargetId, slotTargetId } from './buffer.ts';
import { canonicalJson } from './canonical.ts';
import { isHttpUrl } from './url.ts';

export const BUFFER_ANSWERS_FORMAT = 'buffer-graphql';
/** The networks Stump publishes to. A LinkedIn page and a Facebook group are not among them: only a member's own profile and a Page connect. */
export const PUBLISHED = ['x', 'bluesky', 'mastodon', 'linkedin', 'facebook', 'instagram'];
export const NAMES: Record<string, string> = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon', linkedin: 'LinkedIn', instagram: 'Instagram', facebook: 'Facebook', threads: 'Threads', tiktok: 'TikTok', youtube: 'YouTube', pinterest: 'Pinterest' };
/** Networks that name an account rather than give it a handle: the name is kept as it is written. */
export const NAMED = ['linkedin', 'facebook'];
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const EXPECTED = `Save the answers of Buffer's GraphQL API as {"format":"${BUFFER_ANSWERS_FORMAT}","answers":[…]}: the channels query, then every page of the posts query (docs/switch-from-buffer.md has both).`;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v : null;
const list = (v: unknown): Obj[] => Array.isArray(v) ? v.filter(isObj) : [];
const web = (v: unknown): string | null => typeof v === 'string' && isHttpUrl(v) ? v.trim() : null;
const idOf = (v: unknown): string | null => typeof v === 'string' && v.trim() && v.length <= 200 && !/[\u0000-\u001f]/.test(v) ? v.trim() : null;
const iso = (v: unknown): string | null => { const at = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(at) ? new Date(at).toISOString() : null; };
const zoneOf = (v: unknown): string | null => { try { new Intl.DateTimeFormat('en-US', { timeZone: String(v) }); return text(v); } catch { return null; } };

/** Whether an upload is a set of GraphQL answers and not the older bundle. */
export const isBufferAnswers = (root: unknown): boolean => Array.isArray(root) || isObj(root) && (root.format === BUFFER_ANSWERS_FORMAT || Array.isArray(root.answers) || isObj(root.data));

/** The network's own id, where the post's address carries it. A Bluesky address that names a handle does not. */
function networkIdOf(network: string, url: string | null): string | null {
  if (!url) return null;
  if (network === 'x') return /\/status\/(\d+)/.exec(url)?.[1] ?? null;
  if (network === 'mastodon') return /\/(\d+)\/?$/.exec(url)?.[1] ?? null;
  if (network === 'linkedin') return /urn:li:(?:share|ugcPost|activity):\d+/.exec(url.replace(/%3A/gi, ':'))?.[0] ?? null;
  const at = network === 'bluesky' ? /\/profile\/(did:[^/]+)\/post\/([^/?#]+)/.exec(url) : null;
  return at ? `at://${at[1]}/app.bsky.feed.post/${at[2]}` : null;
}

/** The one utm_campaign the text's links carry, so a post keeps counting for the campaign it was written for. */
function campaignOf(value: string): string | null {
  const found = new Set([...value.matchAll(/[?&]utm_campaign=([^&#\s]+)/g)].map(match => { try { return decodeURIComponent(match[1]!.replace(/\+/g, ' ')); } catch { return match[1]!; } }));
  return found.size === 1 && [...found][0]!.length <= 120 ? [...found][0]! : null;
}

interface Channel { id: string; network: string; handle: string; publishes: boolean; why: string | null; zone: string | null }

export function parseBufferAnswers(root: unknown, limits: Partial<ImportLimits> = {}): ParsedBuffer {
  const max = { ...DEFAULT_LIMITS, ...limits };
  const answers = Array.isArray(root) ? root : isObj(root) && Array.isArray(root.answers) ? root.answers : [root];
  const rejected: RejectedRow[] = [], warnings: ImportWarning[] = [], channels: ImportRow[] = [], slots: ImportRow[] = [];
  const reject = (id: string, kind: string, reason: string) => { rejected.push({ id, kind, line: null, reason, reasons: [reason] }); };
  const warn = (code: string, message: string, id?: string) => { warnings.push({ code, message, ...(id ? { id } : {}) }); };

  const channelNodes = new Map<string, Obj>(), posts: Obj[] = [];
  let pages = 0, comments = 0, rows = 0;
  const count = () => { if (++rows > max.maxRows) throw new ImportInputError('too_many_rows', `The Buffer answers hold more than ${max.maxRows} rows.`); };
  for (const [index, answer] of answers.entries()) {
    const data = isObj(answer) && isObj(answer.data) ? answer.data : isObj(answer) ? answer : {};
    // Buffer answers 200 with errors beside missing data: what it could not read is named, never taken as empty.
    for (const error of isObj(answer) ? list(answer.errors) : []) reject(`answer ${index + 1}`, 'answer', `Buffer answered an error here, so this part is missing: ${text(error.message) ?? 'no message'}. Ask it again.`);
    for (const node of [...list(data.channels), ...(isObj(data.channel) ? [data.channel] : [])]) { const id = idOf(node.id); if (id) channelNodes.set(id, node); }
    if (data.engagementInboxByChannelIds) comments += list((data.engagementInboxByChannelIds as Obj).edges).length;
    if (isObj(data.posts) && Array.isArray(data.posts.edges)) {
      pages++;
      for (const edge of list(data.posts.edges)) if (isObj(edge.node)) { count(); posts.push(edge.node); }
      // A page that says more follows must be followed by its next page, not by the end of the file or the first page of the other query.
      const next = answers.slice(index + 1).find(other => isObj(other) && isObj(other.data) && isObj(other.data.posts)) as { data: { posts: Obj } } | undefined;
      const sentPage = (page: Obj) => list(page.edges).some(edge => isObj(edge.node) && edge.node.status === 'sent');
      if (isObj(data.posts.pageInfo) && data.posts.pageInfo.hasNextPage === true && (!next || sentPage(next.data.posts) !== sentPage(data.posts))) reject(`page ${pages}`, 'answer', `Buffer has more posts after page ${pages} of this file. Ask for the next page with after: "${text((data.posts.pageInfo as Obj).endCursor) ?? 'endCursor'}" until hasNextPage is false, and import all pages together.`);
    }
  }
  if (!channelNodes.size) throw new ImportInputError('bad_format', `This file names no Buffer channels. ${EXPECTED}`);
  if (!pages) throw new ImportInputError('bad_format', `This file has channels and no posts. ${EXPECTED}`);
  if (comments) warn('comments_not_imported', `${comments} comments are in this file and are not imported. After the accounts are connected, stump.inbox.read reads X mentions, the replies to a Bluesky post, and the comments on what Stump itself posts to Facebook and Instagram; answer the others on their networks.`);

  const known = new Map<string, Channel>();
  for (const [id, node] of channelNodes) {
    count();
    const service = String(node.service ?? '').toLowerCase(), network = Object.hasOwn(BUFFER_NETWORKS, service) ? BUFFER_NETWORKS[service]! : service;
    const name = text(node.name) ?? text(node.displayName);
    if (!network || !name) { reject(id, 'channel', 'the channel has no service or no name'); continue; }
    const type = String(node.type ?? '').toLowerCase();
    const unlike = network === 'linkedin' && type === 'page' ? 'a LinkedIn page' : network === 'facebook' && type === 'group' ? 'a Facebook group' : null;
    const publishes = PUBLISHED.includes(network) && !unlike;
    // A Mastodon account is a name on a server: the server Buffer recorded, or the one its own sent posts name.
    const server = network === 'mastodon' ? web(isObj(node.metadata) ? node.metadata.serverUrl : null) ?? web(posts.find(post => post.channelId === id && web(post.externalLink))?.externalLink) : null;
    const instance = server ? new URL(server).origin : null, bare = name.trim().replace(/^@/, '');
    const handle = NAMED.includes(network) ? name.trim() : instance && !bare.includes('@') ? `${bare}@${new URL(instance).host}` : bare;
    const where = unlike ?? NAMES[network] ?? network, zone = zoneOf(node.timezone);
    const why = publishes ? null : `The Buffer import does not set up ${where}`;
    known.set(id, { id, network, handle, publishes, why, zone });
    if (!publishes) { reject(id, 'channel', `${why}. The sent posts of ${handle} come across as history; its queued posts do not. Leave those in Buffer until they have gone out, or have a person post them by hand.`); continue; }
    if (network === 'mastodon' && !instance) warn('mastodon_server', `Buffer's answer does not name the server of ${handle}. Its owner names it when they connect the account.`, id);
    if (node.isQueuePaused === true) warn('queue_paused', `Buffer's queue for ${handle} is paused, so its posts are not going out there now. Ask whether they should before you release them here.`, id);
    if (node.isDisconnected === true || node.isLocked === true) warn('channel_disconnected', `Buffer cannot post to ${handle} now (${node.isLocked === true ? 'the channel is locked' : 'it is disconnected'}): its queued posts have not been going out there.`, id);
    channels.push({ kind: 'channel', sourceId: channelTargetId(id), payload: { network, handle, display_name: text(node.displayName) ?? handle, channel_type: text(node.type), time_zone: zone, ...(instance ? { instance } : {}),
      owner: { kind: 'company' }, state: 'awaiting_reconnect', import_ref: { source: 'buffer', profile_id: id } } });
    const seen = new Set<string>();
    if (!zone && list(node.postingSchedule).length) warn('channel_time_zone', `${handle} has no usable time zone; its posting times are not imported.`, id);
    for (const group of zone ? list(node.postingSchedule) : []) {
      const day = String(group.day ?? '').slice(0, 3).toLowerCase();
      if (group.paused === true || !DAYS.includes(day)) continue;
      for (const value of Array.isArray(group.times) ? group.times : []) {
        const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value).trim());
        if (!m) { reject(`${id}/${day}`, 'slot', `the posting time ${JSON.stringify(value)} is not HH:MM`); continue; }
        const time = `${m[1]!.padStart(2, '0')}:${m[2]}`, slot = slotTargetId(id, day, time);
        if (seen.has(slot)) continue;
        seen.add(slot); count();
        slots.push({ kind: 'slot', sourceId: slot, payload: { channel_key: channelTargetId(id), network, day, time, time_zone: zone } });
      }
    }
  }

  // Pages can overlap when a post changes between two reads: the newest state wins, and a post that went out is never still queued.
  const latest = new Map<string, Obj>();
  const rank = (post: Obj) => post.status === 'sent' ? Infinity : Date.parse(String(post.updatedAt ?? '')) || 0;
  posts.forEach((post, index) => {
    const id = idOf(post.id);
    if (!id) { reject(`posts[${index}]`, 'post', 'the post has no id'); return; }
    const earlier = latest.get(id);
    if (earlier) warn('duplicate_update', `Post ${id} is on two pages and is imported once${canonicalJson(earlier as never) === canonicalJson(post as never) ? '' : ', as its newest state'}.`, id);
    if (!earlier || rank(post) > rank(earlier)) latest.set(id, post);
  });

  const sentRows: ImportRow[] = [], queuedRows: ImportRow[] = [], draftRows: ImportRow[] = [], unlinked: string[] = [];
  let history = 0;
  for (const [id, post] of latest) {
    const channel = known.get(String(post.channelId)), status = String(post.status ?? '').toLowerCase();
    const kind = status === 'sent' ? 'sent' : status === 'scheduled' ? 'queued' : 'buffer_draft';
    if (!channel) { reject(id, kind, `its channel ${String(post.channelId)} is not in the file's channels`); continue; }
    const meta = isObj(post.metadata) ? post.metadata : {}, thread = list(meta.thread), body = typeof post.text === 'string' ? post.text : '';
    const tags = list(post.tags).map(tag => text(tag.name)).filter((name): name is string => !!name);
    const assets = thread.length > 1 ? thread.flatMap((part, index) => list(part.assets).map(asset => ({ asset, part: index }))) : list(post.assets).map(asset => ({ asset, part: 0 }));
    if (!body.trim() && !assets.length && !thread.length) { reject(id, kind, 'the post has neither text nor media'); continue; }
    if (status === 'sent') {
      const postedAt = iso(post.sentAt) ?? iso(post.dueAt), url = web(post.externalLink);
      if (!postedAt) { reject(id, 'sent', 'the post has no sent time'); continue; }
      if (!url) unlinked.push(id);
      // Buffer writes 0 where the network reported nothing, so a 0 here is unknown and is left out.
      const results: JsonObject = {};
      for (const metric of list(post.metrics)) if (typeof metric.type === 'string' && typeof metric.value === 'number' && Number.isFinite(metric.value) && metric.value > 0) results[metric.type] = metric.value;
      if (!channel.publishes) history++;
      sentRows.push({ kind: 'sent', sourceId: sentTargetId(id), payload: {
        network: channel.network, channel_key: channel.publishes ? channelTargetId(channel.id) : null, url, network_id: networkIdOf(channel.network, url),
        text: thread.length > 1 ? thread.map(part => text(part.text) ?? '').join('\n\n') : body, posted_at: postedAt, state: 'posted', route: 'published', results, results_read_at: iso(post.metricsUpdatedAt),
        // Only an address on the network shows the post was there; one a person was reminded to publish may never have been.
        confirmed: !!url, by: channel.publishes ? 'Buffer' : `Buffer (${channel.handle})`, campaign: campaignOf(body) ?? (tags.join(', ').slice(0, 120) || null),
        import_ref: { source: 'buffer', update_id: id, profile_id: channel.id } } });
      continue;
    }
    const due = iso(post.dueAt), when = due ? ` It is due ${due}.` : '';
    if (!channel.publishes) { reject(id, kind, `"${body.trim().slice(0, 60)}" for ${channel.handle}: ${channel.why}.${when} Leave it in Buffer until it has gone out, or have a person post it by hand.`); continue; }
    if (status === 'sending') { reject(id, 'queued', 'Buffer is sending it now. Read Buffer again in a few minutes and import that file.'); continue; }
    if (!['scheduled', 'needs_approval', 'draft', 'error'].includes(status)) { reject(id, kind, `Buffer calls it "${status}", which is not a state this import knows`); continue; }
    if (status === 'scheduled' && !due) { reject(id, 'queued', 'the post is scheduled and has no time'); continue; }

    if (isObj(meta.retweet)) { reject(id, kind, `It quotes or reposts ${web(meta.retweet.url) ?? 'another post'}, which this import cannot do.${when} Have a person post it by hand.`); continue; }

    // Buffer marks a Facebook or Instagram post as a post, a story or a reel. Stump publishes posts.
    const shape = ['facebook', 'instagram'].includes(channel.network) ? String(meta.type ?? '').toLowerCase() : '';
    if (shape === 'story' || shape === 'reel') { reject(id, kind, `"${body.trim().slice(0, 60)}" for ${channel.handle} is a ${shape}, which Stump does not post.${when} Leave it in Buffer until it has gone out, or have a person post it by hand.`); continue; }

    // A card shows on Bluesky, LinkedIn and Facebook; elsewhere, and on a later part of a thread, its address has to be in the text.
    const card = isObj(meta.linkAttachment) ? meta.linkAttachment : null, cardUrl = web(card?.url), comment = text(meta.firstComment);
    const carded = cardUrl && ['bluesky', 'linkedin', 'facebook'].includes(channel.network);
    const notes = list(post.notes).map(note => text(note.text)).filter((note): note is string => !!note);
    const leftOut = [...(comment ? ['first_comment'] : []), ...(cardUrl && !body.includes(cardUrl) && (!carded || assets.length) ? ['link'] : [])];
    const label = `"${body.trim().slice(0, 40)}" on ${NAMES[channel.network]}${due ? ` (due ${due})` : ''}`;
    if (comment) warn('first_comment', `${label} has a first comment. Stump does not add one: put its words or link in the post, or add it by hand once the post is out.`, id);
    if (leftOut.includes('link')) warn('link_attachment', `${label} has a link beside its text (${cardUrl}) that its network will not show from Stump. Put it in the text.`, id);
    const files = assets.map(({ asset, part }) => /^(video|document|application)/.exec(text(asset.mimeType) ?? text(asset.type) ?? '')?.[1]?.replace('application', 'document') ?? (part ? 'picture on a later part' : null)).filter(file => file !== null);
    if (files.length) warn('media_not_imported', `${label} has a ${[...new Set(files)].join(' and a ')}, which Stump does not post. It arrives held, without it.`, id);
    const bare = assets.flatMap(({ asset, part }, index) => !part && isObj(asset.image) && !text(asset.image.altText) ? [index + 1] : []);
    if (bare.length) warn('alt_text_missing', `${label} has no description of its picture${assets.length > 1 ? ` ${bare.join(', ')}` : ''}. Stump does not send it until someone adds one.`, id);
    if (post.schedulingType === 'notification') warn('notification_post', `${label} only reminds a person in Buffer. Released here, Stump sends it itself.`, id);
    const row: JsonObject = {
      format: thread.length > 1 ? 'thread' : 'post', state: status === 'scheduled' ? 'paused' : 'draft', network: channel.network, channel_key: channelTargetId(channel.id), text: body, scheduled_at: status === 'scheduled' ? due : null,
      ...(thread.length > 1 ? { parts: thread.map(part => text(part.text) ?? '') } : {}), campaign: campaignOf([body, ...thread.map(part => String(part.text ?? ''))].join('\n')),
      ...(assets.length ? { pictures: assets.map(({ asset, part }) => ({ url: web(asset.source), type: text(asset.mimeType) ?? text(asset.type), alt: isObj(asset.image) ? text(asset.image.altText) : null, ...(part ? { part: part + 1 } : {}) })) } : {}),
      ...(text(meta.spoilerText) ? { content_warning: text(meta.spoilerText) } : {}),
      ...(carded && !assets.length ? { link: { url: cardUrl, title: text(card!.title) ?? cardUrl, ...(text(card!.text) ? { description: text(card!.text) } : {}) } } : {}),
      // What Buffer kept beside the post, for whoever carries it on.
      buffer: { status, due_at: due, author: isObj(post.author) ? text(post.author.name) : null, ...(tags.length ? { tags } : {}), ...(notes.length ? { notes } : {}), ...(comment ? { first_comment: comment } : {}), ...(leftOut.includes('link') ? { link: cardUrl } : {}),
        ...(isObj(post.error) ? { error: text(post.error.message) } : {}) },
      media: null, import_ref: { source: 'buffer', update_id: id, profile_id: channel.id },
    };
    (status === 'scheduled' ? queuedRows : draftRows).push({ kind, sourceId: status === 'scheduled' ? queuedTargetId(id) : draftTargetId(id), payload: row });
  }
  if (unlinked.length) warn('no_permalink', `${unlinked.length} sent ${unlinked.length === 1 ? 'post has' : 'posts have'} no address on the network, so nothing here confirms ${unlinked.length === 1 ? 'it was' : 'they were'} published: ${unlinked.slice(0, 5).join(', ')}${unlinked.length > 5 ? ' and more' : ''}.`);
  return { source: 'buffer', rows: [...channels, ...slots, ...sentRows, ...queuedRows, ...draftRows], rejected, warnings,
    summary: { channels: channels.length, sent: sentRows.length, queued: queuedRows.length, drafts: draftRows.length, history_only: history } };
}
