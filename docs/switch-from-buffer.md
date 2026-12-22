Bring your Buffer accounts, queue, drafts and sent posts into Stump, without anything posting twice.

## What Buffer gives you

Buffer has no export file for its queue. Its help says ["We don't currently support exporting scheduled posts directly"](https://support.buffer.com/articles/how-to-use-buffers-calendar-feature-FSSKbH32DN), and the Insights CSV holds shortened texts of sent posts only. What every plan does have is [Buffer's API](https://developers.buffer.com) with a personal key. The move uses that. (Buffer pages read on 22 December 2026.)

1. The Buffer organization's owner opens [Settings → API](https://publish.buffer.com/settings/api) and creates a key. An older key can lack newer permissions, so make a new one. The key acts for the whole Buffer account: keep it out of chats and files, and delete it when the move is done.
2. Save everything with the helper in this repository. It only reads, and it stops with the reason if Buffer's answer is short of anything.

```sh
BUFFER_API_KEY=… node scripts/stump/buffer-export.mjs --out buffer.json
```

`--since 2026-01-01` limits the sent posts. Buffer keeps sent and failed posts for [two years](https://developers.buffer.com/guides/posts-and-scheduling.md#retrieving-posts). A file may be up to 8 MiB, which is several thousand posts.

Without the helper, save the raw answers yourself as `{"format":"buffer-graphql","answers":[…]}`: first `channels`, then every page of `posts` for `scheduled`, `needs_approval`, `draft`, `error` and `sending`, then every page of `posts` for `sent`. The exact queries are in `scripts/stump/buffer-export.mjs`. The older `buffer-api-v1` bundle still imports.

## What comes across

| In Buffer | In Stump |
| --- | --- |
| X, Bluesky, Mastodon and personal LinkedIn channels | Accounts that wait for their owner to connect them |
| Posting schedule, in the channel's time zone | The account's queue slots. A paused day is left out |
| Scheduled posts, threads included | Paused posts with the same time, text, links and campaign tag. Times stay fixed moments, so a clock change does not move them |
| Pictures | Fetched from Buffer onto their posts, with their alt text |
| Posts waiting for approval, drafts, failed posts | Drafts. `options.buffer` keeps the state, time, author's name, tags, notes and error |
| Sent posts with results | [Ledger](/docs/ledger) history marked as imported, with the campaign of their links or their Buffer tags |

These do not come across, and the dry run names each one:

- **Channels Stump does not publish to**, such as Instagram and LinkedIn pages. Their sent posts arrive as history. Their queued posts stay in Buffer or are posted by hand.
- **Videos, documents, pictures over 1,900,000 bytes, and pictures on later parts of a thread.** The post stays held and says why. Attach a smaller copy, or discard it and write it again without.
- **First comments, quotes and reposts.**
- **Comments people left.** After connecting, `stump.inbox.read` reads X mentions and the replies to a Bluesky post. Answer the others on their networks.
- **Notes in Buffer's newer Notes panel**, which its posts query does not return.

Buffer writes 0 where a network reported no number. Stump leaves those out, so a missing result means unknown.

## Move in this order

1. **Review.** Under **Settings → Import**, choose the file. The dry run shows the counts, what is refused and why, and notes worth knowing. Nothing is written yet. Compare the counts with Buffer.
2. **Apply.** Pictures and draft checks follow the records. Leave Buffer's posts in place until every picture has arrived, because Buffer keeps a picture only while a post uses it.
3. **Fix what is held.** A post can wait for a picture, alt text, or proof of a number it states.
4. **Connect each account.** Its owner signs in from the account's own **Reconnect** link. Signing in to X, Bluesky or Mastodon under another name is refused, so the queue does not go out under the wrong one. If the account was renamed since Buffer recorded it, enter its new handle before you reconnect (an agent passes it as `handle`). LinkedIn gives names and no handles: check the name shown.
5. **Empty Buffer's queue**, posts waiting for approval included, for the accounts that moved. Pausing Buffer is not enough: someone can resume it.
6. **Save and import a second file.** A post that went out meanwhile is recorded as sent and will not go out again, also when you had already released it here. A post Buffer moved between its drafts and its queue is listed as already in Stump, with Buffer's state and time; change it here if they matter. If the file still holds a post you released here, remove it from Buffer now: Stump cannot stop Buffer from sending it. A post missing from the new file is only named. That does not prove Buffer let it go.
7. **Record the removal and release.** The posts go back to their times. Posts already past their time wait for you.

Running the same file again changes nothing. **Undo last import** removes what the import created and keeps what you edited or sent since.

## What only the owner can do

- Create the Buffer key, and delete it afterwards.
- Sign in to each network account.
- Set X's Automated label if an agent will post there.
- Empty Buffer's queue and confirm it here.
- Decide who approves posts, and what happens to queued posts for accounts Stump does not publish to.

## When Buffer can go

Switch Buffer off when all of these are true: every account you moved is connected, no post is still paused with the import hold, the first post has gone out from Stump on each account, and Buffer holds no queued post you still want. If Instagram or a LinkedIn page still has a queue there, keep Buffer for those. Save a last file first, because Buffer's history goes with the account.

## Run the move as the company's agent

The import runs in the owner's signed-in session, like the screen. Everything after it is on the agent door. An integration that already has that session calls `POST /api/operator/import/<step>?source=buffer` with the app's exact `Origin`:

1. `uploads`: the file in 64 KiB parts, each `{name, bundleSha256, totalBytes, totalChunks, index, chunkSha256, base64}`. Send the `uploadId` from the first answer with every later part.
2. `plan` with `{uploadId}` writes nothing. Read `summary` (with `warnings`), `rejected` and `changes`. A refusal gives its `reason`.
3. `apply` with `{planId, reviewedFingerprint: fingerprint}`. One call writes up to 20 records. Repeat until `job.state` is `completed`; a year of posts takes around fifty calls.
4. `status` with `{planId}`, which fetches up to 8 pictures a call from public https addresses, until `pictures.waiting` and `checks_waiting` are both 0. `pictures.failed` names each post and the reason.
5. `undo` with `{planId}`, repeated until `job.state` is `undone`. `kept` names what stayed.

Then follow [Take over a Buffer queue](/docs/agents#take-over-a-buffer-queue).
