// Reader for a posts file: the accounts and posts of any tool without a reader
// of its own here (Metricool, Later, a network's own archive), written by whoever
// moves the company from what that tool really gives its customers:
//   { format: 'stump-posts', from: 'Metricool', time_zone, accounts: [...], posts: [...] }
// docs/switch-from-metricool.md has the layout. The rows are the ones ./buffer.ts
// gives, so the same preview, hold, clearance and Undo apply, and every record
// keeps the name of the tool it came from.
import type { ImportLimits, ImportRow, ImportWarning, JsonObject, ParsedPosts, RejectedRow } from './types.ts';
import { DEFAULT_LIMITS, ImportInputError } from './types.ts';
// The networks Stump publishes to. History from any other network still comes along.
import { NAMED, NAMES, PUBLISHED } from './buffer-graphql.ts';
import { isHttpUrl } from './url.ts';

export const POSTS_FORMAT = 'stump-posts';
const EXPECTED = `Write what the other tool gives you as {"format":"${POSTS_FORMAT}","from":"Metricool","time_zone":"Europe/London","accounts":[{"id":"x","network":"x","handle":"company"}],"posts":[{"id":"your own lasting id","account":"x","status":"scheduled, draft or sent","text":"…","at":"2027-03-15T08:30"}]}. docs/switch-from-metricool.md has every field.`;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v : null;
const short = (v: unknown, max: number): string | null => { const s = text(v)?.trim(); return s && s.length <= max && !/[\u0000-\u001f]/.test(s) ? s : null; };
const web = (v: unknown): string | null => typeof v === 'string' && isHttpUrl(v) ? v.trim() : null;
const iso = (ms: number) => new Date(ms).toISOString();

/** The tool's name as an id part, so posts of two tools never share a record. */
export const toolKey = (from: string): string => from.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
export const postKey = (from: string, id: string): string => `${toolKey(from)}:${id}`;
export const postsChannelId = (key: string): string => `posts-channel:${key}`;
export const postsSentId = (key: string): string => `posts-sent:${key}`;
export const postsQueuedId = (key: string): string => `posts-queued:${key}`;
export const postsDraftId = (key: string): string => `posts-draft:${key}`;

const ROOT = ['format', 'from', 'time_zone', 'accounts', 'posts'];
const ACCOUNT = ['id', 'network', 'handle', 'display_name', 'instance'];
const POST = ['id', 'account', 'status', 'text', 'parts', 'at', 'pictures', 'campaign', 'content_warning', 'note', 'url', 'network_id', 'results', 'results_read_at'];
const PICTURE = ['url', 'alt'];
const others = (value: Obj, known: string[]) => Object.keys(value).filter(key => !known.includes(key));

interface Account { network: string; handle: string; publishes: boolean }

/** `readTime` answers the instant a time names, read in the zone when it has no offset of its own; null when it is not a time. */
export function parsePostsFile(input: string, readTime: (at: string, zone: string | null) => number | null, limits: Partial<ImportLimits> = {}): ParsedPosts {
  const max = { ...DEFAULT_LIMITS, ...limits };
  if (input.length > max.maxChars) throw new ImportInputError('input_too_large', `The posts file is ${input.length} characters; the limit is ${max.maxChars}.`);
  let root: unknown;
  try { root = JSON.parse(input.replace(/^\ufeff/, '')); } catch { throw new ImportInputError('bad_json', `This is not a posts file: it is not JSON. ${EXPECTED}`); }
  if (!isObj(root) || root.format !== POSTS_FORMAT) throw new ImportInputError('bad_format', `This is not a posts file. ${EXPECTED}`);
  const bad = (reason: string): never => { throw new ImportInputError('bad_format', reason); };
  const from = short(root.from, 60) ?? bad('from names the tool these posts come from, such as "Metricool", in at most 60 characters. Stump shows it on every record.');
  if (!toolKey(from)) bad('from needs a letter or a number.');
  if (!Array.isArray(root.accounts) || !root.accounts.length || !Array.isArray(root.posts)) bad(`The file needs a list of accounts and a list of posts. ${EXPECTED}`);
  const zone = root.time_zone === undefined ? null : short(root.time_zone, 64);
  if (root.time_zone !== undefined && (!zone || readTime('2026-01-01T00:00', zone) === null)) bad(`time_zone ${JSON.stringify(root.time_zone)} is not a time zone name such as "Europe/London".`);
  const extra = others(root, ROOT);
  if (extra.length) bad(`The file has fields Stump does not read: ${extra.join(', ')}. It reads ${ROOT.join(', ')}.`);

  const rejected: RejectedRow[] = [], warnings: ImportWarning[] = [], channels: ImportRow[] = [], sent: ImportRow[] = [], queued: ImportRow[] = [], drafts: ImportRow[] = [];
  const reject = (id: string, kind: string, ...reasons: string[]) => { rejected.push({ id, kind, line: null, reason: reasons.join('; '), reasons }); };
  const warn = (code: string, message: string, id: string) => { warnings.push({ code, message, id }); };
  const accountsIn = root.accounts as unknown[], postsIn = root.posts as unknown[];
  if (accountsIn.length + postsIn.length > max.maxRows) throw new ImportInputError('too_many_rows', `The posts file holds more than ${max.maxRows} rows.`);

  const accounts = new Map<string, Account>(), named = new Set<string>();
  accountsIn.forEach((value, index) => {
    const id = isObj(value) ? short(value.id, 100) : null, label = id ?? `accounts[${index}]`;
    if (!isObj(value) || !id) return reject(label, 'account', 'the account has no id for its posts to name');
    if (named.has(id)) return reject(label, 'account', 'an account with this id is already in the file');
    named.add(id);
    const network = short(value.network, 40)?.toLowerCase(), handle = short(value.handle, 300)?.replace(NAMED.includes(network ?? '') ? /^$/ : /^@/, ''), unknown = others(value, ACCOUNT);
    if (!network || !handle) return reject(label, 'account', 'the account needs its network (x, bluesky, mastodon, linkedin, facebook, instagram, …) and its handle there');
    if (unknown.length) return reject(label, 'account', `it has fields Stump does not read: ${unknown.join(', ')}`);
    const publishes = PUBLISHED.includes(network), instance = web(value.instance);
    accounts.set(id, { network, handle, publishes });
    if (!publishes) return warn('history_only', `Stump does not publish to ${NAMES[network] ?? network}. The sent posts of ${handle} come across as history; its queue does not.`, id);
    channels.push({ kind: 'channel', sourceId: postsChannelId(postKey(from, id)), payload: { network, handle, display_name: short(value.display_name, 300) ?? handle, time_zone: zone, ...(instance ? { instance: new URL(instance).origin } : {}) } });
  });

  const seen = new Set<string>(), words = new Map<string, string>();
  // Sent posts whose pictures, note or content warning the ledger has no place for.
  const bare: string[] = [];
  let history = 0;
  postsIn.forEach((value, index) => {
    const id = isObj(value) ? short(value.id, 200) : null, label = id ?? `posts[${index}]`;
    if (!isObj(value) || !id) return reject(label, 'post', 'the post has no id. Give each post one that stays the same in every later file, so a change to it is seen as a change');
    const status = value.status, kind = status === 'scheduled' ? 'queued' : String(status);
    if (seen.has(id)) return reject(label, 'post', 'another post in the file has this id. Give each post its own lasting ID and use it in every later file');
    seen.add(id);
    if (status !== 'sent' && status !== 'scheduled' && status !== 'draft') return reject(label, 'post', 'status must be scheduled, draft or sent');
    const account = accounts.get(String(value.account)), problems: string[] = [];
    if (!account) return reject(label, kind, `its account ${JSON.stringify(value.account ?? null)} is not one of the file's accounts`);
    const unknown = others(value, POST);
    if (unknown.length) problems.push(`it has fields Stump does not read: ${unknown.join(', ')}. Put what only a person needs in note`);
    const parts = Array.isArray(value.parts) ? value.parts.map(text) : null, body = parts ? parts.join('\n\n') : typeof value.text === 'string' ? value.text : '';
    if (parts && (parts.length < 2 || parts.some(part => part === null) || value.text !== undefined)) problems.push('parts is a thread of two texts or more, instead of text');
    const at = typeof value.at === 'string' ? readTime(value.at, zone) : null;
    if (value.at !== undefined && value.at !== null && at === null) problems.push(zone ? `at ${JSON.stringify(value.at)} is not a time such as 2027-03-15T08:30` : `at ${JSON.stringify(value.at)} needs an offset, or a time_zone in the file`);
    else if (at === null && status !== 'draft') problems.push(`a ${status} post needs its time in at`);
    const pictures: JsonObject[] = [];
    for (const picture of Array.isArray(value.pictures) ? value.pictures : value.pictures == null ? [] : [null]) {
      if (!isObj(picture) || others(picture, PICTURE).length || picture.url != null && !web(picture.url)) problems.push('pictures is a list of {"url": its public https address or null, "alt": what it shows}');
      else pictures.push({ url: web(picture.url), type: /\.(mp4|mov|m4v|webm)(\?|$)/i.test(String(picture.url)) ? 'video' : null, alt: text(picture.alt) });
    }
    if (!body.trim() && !pictures.length) problems.push('the post has neither text nor pictures');
    const campaign = value.campaign == null ? null : short(value.campaign, 120);
    if (value.campaign != null && !campaign) problems.push('campaign is at most 120 characters');
    // A network's id written as a number loses its last digits, and nothing of the wrong kind is dropped unsaid.
    for (const field of ['text', 'note', 'content_warning', 'network_id', 'url']) if (value[field] != null && typeof value[field] !== 'string') problems.push(`${field} is text in quotes`);
    const note = text(value.note);

    if (status === 'sent') {
      const results: JsonObject = {};
      // A number the tool did not give is left out or null: unknown, never zero.
      if (value.results != null && !isObj(value.results)) problems.push('results is an object of numbers, such as {"likes":12}');
      for (const [name, number] of Object.entries(isObj(value.results) ? value.results : {})) {
        if (number === null) continue;
        if (typeof number !== 'number' || !Number.isFinite(number) || number < 0) problems.push(`the result ${name} is not a number. Leave out what the tool does not say`);
        else results[name] = number;
      }
      const read = typeof value.results_read_at === 'string' ? readTime(value.results_read_at, zone) : null;
      if (value.results_read_at != null && read === null) problems.push('results_read_at is not a time');
      if (value.url != null && !web(value.url)) problems.push('url is not a web address');
      if (problems.length) return reject(label, kind, ...problems);
      if (!account.publishes) history++;
      if (pictures.length || note || text(value.content_warning)) bare.push(id);
      sent.push({ kind: 'sent', sourceId: postsSentId(postKey(from, id)), payload: {
        network: account.network, channel_key: account.publishes ? postsChannelId(postKey(from, String(value.account))) : null, url: web(value.url), network_id: short(value.network_id, 300), text: body, posted_at: iso(at!),
        // A history-only author has no Stump account. Keep the file's lasting ID across handle changes.
        ...(!account.publishes ? { history_account: String(value.account) } : {}),
        results, results_read_at: read === null ? null : iso(read), by: account.publishes ? from : `${from} (${account.handle})`, campaign, from } });
      return;
    }
    if (problems.length) return reject(label, kind, ...problems);
    if (!account.publishes) return reject(label, kind, `"${body.trim().slice(0, 60)}" is for ${account.handle} on ${NAMES[account.network] ?? account.network}, which Stump does not publish to.${at === null ? '' : ` It is due ${iso(at)}.`} Leave it in ${from} until it has gone out, or have a person post it by hand`);
    const same = `${String(value.account)}|${at}|${body.trim()}`, twin = words.get(same);
    if (twin && at !== null) warn('same_post', `${id} and ${twin} are the same words for the same account at the same time. Both come across; if one was a slip, leave it out.`, id);
    words.set(same, id);
    const key = postKey(from, id), draft = status === 'draft';
    (draft ? drafts : queued).push({ kind: draft ? 'buffer_draft' : 'queued', sourceId: draft ? postsDraftId(key) : postsQueuedId(key), payload: {
      network: account.network, channel_key: postsChannelId(postKey(from, String(value.account))), text: body, ...(parts ? { parts: parts as string[] } : {}), scheduled_at: draft || at === null ? null : iso(at), media: null, campaign,
      ...(pictures.length ? { pictures } : {}), ...(text(value.content_warning) ? { content_warning: text(value.content_warning) } : {}),
      source_post: { from, id, status, due_at: at === null ? null : iso(at), ...(note ? { note } : {}) }, import_ref: { source: 'posts', update_id: key } } });
  });
  if (bare.length) warn('history_bare', `${bare.length} sent ${bare.length === 1 ? 'post names' : 'posts name'} pictures, a note or a content warning, which the ledger does not keep: ${bare.slice(0, 5).join(', ')}${bare.length > 5 ? ', …' : ''}. Their words, times, addresses and results come across. Keep the old files for the rest.`, bare[0]!);
  return { source: 'posts', from, rows: [...channels, ...sent, ...queued, ...drafts], rejected, warnings,
    summary: { channels: channels.length, sent: sent.length, queued: queued.length, drafts: drafts.length, history_only: history } };
}
