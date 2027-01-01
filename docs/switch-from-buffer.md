Bring your Buffer accounts, queue, drafts and sent posts into Stump, without anything posting twice.

## What Buffer gives you

Buffer has no export file for its queue. Its help says ["We don't currently support exporting scheduled posts directly"](https://support.buffer.com/articles/how-to-use-buffers-calendar-feature-FSSKbH32DN), and the Insights CSV holds shortened texts of sent posts only. What every plan does have is [Buffer's API](https://developers.buffer.com) with a personal key. The move uses that. (Buffer pages read on 22 December 2026.)

1. The Buffer organization's owner opens [Settings → API](https://publish.buffer.com/settings/api) and creates a key. An older key can lack newer permissions, so make a new one. The key acts for the whole Buffer account. Keep it out of chats: save it in a file only you can read, tell your agent the file's name, and delete the key and the file when the move is done.
2. Save everything with the helper from this repository. It is one file that needs only Node, so it also runs without a checkout. It only reads, and it stops with the reason if Buffer's answer is short of anything.

```sh
curl -fsSLO https://raw.githubusercontent.com/just-every/run-stump/main/scripts/stump/buffer-export.mjs
BUFFER_API_KEY="$(cat ~/buffer-key.txt)" node buffer-export.mjs --out buffer.json
```

`--since 2026-01-01` limits the sent posts. Buffer keeps sent and failed posts for [two years](https://developers.buffer.com/guides/posts-and-scheduling.md#retrieving-posts). A file may be up to 8 MiB, which is several thousand posts.

Without the helper, save the raw answers yourself as `{"format":"buffer-graphql","answers":[…]}`: first `channels`, then every page of `posts` for `scheduled`, `needs_approval`, `draft`, `error` and `sending`, then every page of `posts` for `sent`. The exact queries are in `scripts/stump/buffer-export.mjs`. The older `buffer-api-v1` bundle still imports.

## What comes across

| In Buffer | In Stump |
| --- | --- |
| X, Bluesky, Mastodon, personal LinkedIn, Facebook Page and Instagram channels | Accounts that wait for their owner to connect them |
| Posting schedule, in the channel's time zone | The account's queue slots. A paused day is left out |
| Scheduled posts, threads included | Paused posts with the same time, text, links and campaign tag. Times stay fixed moments, so a clock change does not move them |
| Pictures | Fetched from Buffer onto their posts, with their alt text |
| Posts waiting for approval, drafts, failed posts | Drafts that cannot be scheduled until you confirm Buffer no longer holds them. `options.buffer` keeps the state, time, author's name, tags, notes and error |
| Sent posts with results | [Ledger](/docs/ledger) history marked as imported, with the campaign of their links or their Buffer tags |

These do not come across. The dry run names what the file shows; a picture's size is known only when Apply fetches it:

- **Channels this import does not set up**, such as LinkedIn pages, Facebook groups, Threads and TikTok. Their sent posts arrive as history. Their queued posts stay in Buffer or are [posted by hand from Stump](#posts-a-person-puts-up).
- **Stories and reels** on Facebook and Instagram. Leave those in Buffer until they have gone out.
- **Videos, documents, pictures over 1,900,000 bytes, and pictures on later parts of a thread.** The post stays held and says why. Attach a smaller copy, or discard it and write it again without. A thread that had pictures on later parts has to be written again.
- **First comments, quotes and reposts.**
- **Comments people left.** After connecting, `stump.inbox.read` reads X mentions, the replies to a Bluesky post, and the comments on what Stump itself posts to Facebook and Instagram. Answer the others on their networks.
- **Pictures of posts already sent.** The history keeps the text, link and results. The picture stays on the network.
- **Ideas**, and **notes in Buffer's newer Notes panel**, which its posts query does not return. Copy what you still want by hand.

Buffer writes 0 where a network reported no number. Stump leaves those out, so a missing result means unknown. If a later file has no number for a result Stump already holds, the saved one stays and the ledger says it comes [from an earlier report](/docs/ledger#figures-a-later-report-leaves-out). A sent post without a link in a later file [keeps the saved link](/docs/ledger#a-link-a-later-file-leaves-out).

## Move in this order

Stump sends a post only while it is running, so first it has to be [deployed](/docs/deploy) or on a computer that stays on. On one computer, colleagues can [use it only there](/docs/team).

1. **Review.** Under **Settings → Import**, choose the file. The dry run shows the counts, what is refused and why, and notes worth knowing. Nothing is written yet. Compare the counts with Buffer.
2. **Apply.** Pictures and draft checks follow the records. Leave Buffer's posts in place until every picture has arrived, because Buffer keeps a picture only while a post uses it.
3. **Fix what is held.** A post can wait for a picture, alt text, or proof of a number it states.
4. **Connect each account.** Its owner presses **Sign in** beside the account under **Settings, Accounts**. Signing in under another name is refused, so the queue does not go out under the wrong one. If the account was renamed since Buffer recorded it, enter the name it has now before you sign in (an agent passes it as `handle`). LinkedIn gives names and no handles, and two people can share one: check the name shown. A Facebook Page and an Instagram account connect through [your company's own Meta app](/docs/accounts#facebook-pages-and-instagram), which you set up first. Buffer knows a Page by its name; if two of yours share it, use each account's own **Sign in** button and choose the Page. An Instagram post needs a JPEG picture, so one with a PNG is held until you replace it.
5. **Have everyone stop using Buffer, then save and import a second file.** It brings in what colleagues changed or added since the first. Emptying Buffer before this loses those changes. Do the steps from here on in one sitting, on a day with hours to spare before the next post is due.
6. **Empty Buffer's queue**, drafts and posts waiting for approval included, for the accounts that moved. Read each post before you delete it: one that Stump does not hold was added since the second file. Pausing Buffer is not enough: someone can resume it.
7. **Save and import a third file** to see that Buffer is empty and what it sent until then. A post that went out meanwhile is recorded as sent and will not go out again, also when you had already released it here. A post Buffer moved between its drafts and its queue is listed as already in Stump, with Buffer's state and time; change it here if they matter. If the file still holds a post you released here, remove it from Buffer now: Stump cannot stop Buffer from sending it. A post missing from a newer file is only named. Before you emptied Buffer it means a colleague removed it there, so ask whether to `discard` it here. Afterwards it is what you should see. It does not prove Buffer let the post go.
8. **Record the removal and release.** Queued posts go back to their times. Posts already past their time wait for you. Drafts, and posts that waited for approval, stay drafts: once confirmed you can schedule each one, and it does not ask again when you edit it.
9. **Look into Buffer once more after the release**, and again before the first posts of the next morning: save and import another file. A colleague with an old window open can plan a post there again minutes after you emptied it, and then it goes out from both. The preview names a post Buffer plans again with the words of one Stump has. Delete that one in Buffer. Pausing those channels in Buffer as well does no harm, but anybody can resume them.

Running the same file again changes nothing. A later file with other words, pictures or another time for a post nobody edited here names the change in its preview. A post that somebody edited here, also only its picture description, keeps its edit: the preview and the owner's request name it, with the words or the time the file has, and you put that change in by hand after the release. Applying the file puts the post back on hold, also when you had released it, so nobody's release covers words they have not seen. **Undo last import** removes what the import created and keeps what you edited or sent since, and a post a reviewer has signed off or commented on.

## Posts a person puts up

Stump does not publish to a LinkedIn page, or send a document such as a PDF. For a page, or for a Facebook or Instagram account you do not connect, it can hold the words and picture for a person who posts them by hand. It sends that person no reminder, so put the times in their calendar, and a PDF for a personal profile as well. If you rely on Buffer's phone reminders, or on a LinkedIn page posting by itself, keep Buffer for that channel.

[Your own page or profile](/docs/handoffs#your-own-page-or-profile) has the steps. If the post came across as a draft on another account, `discard` that copy first. Otherwise it holds the hand-off as a near duplicate.

## What only the owner can do

- Create the Buffer key, and delete it afterwards.
- Allow an agent to import, if an agent does the move.
- Create your own developer apps for X, LinkedIn, and Facebook with Instagram, for those you use: see [Accounts](/docs/accounts#your-own-network-apps). X charges for each post, and more for one with a link: see [Networks](/docs/networks).
- Invite the colleagues who write or approve, under **Settings → Team**, with their connection to the company. Each has to sign in once. An agent can send the invitation with `connection`, but only you can record it later.
- Sign in to each network account.
- Set X's Automated label if an agent will post there. Without it the agent writes and a person releases and schedules every X post, again after each change an agent makes to it.
- Empty Buffer's queue and confirm it here.
- Decide who approves posts, and what happens to queued posts for accounts Stump does not publish to.

## When Buffer can go

Switch Buffer off when all of these are true: every account you moved is connected, no post or draft still waits with the import hold, the first post has gone out from Stump on each account, and Buffer holds no queued post you still want. If a LinkedIn page, a Facebook group, stories or reels still have a queue there, keep Buffer for those. Ask each colleague to look for their own posts in Stump first: files can only show what was in Buffer when they were saved. Save a last file too, because Buffer's history goes with the account.

Buffer tells you when a post fails and reminds a phone when one has to be posted by hand. Stump [mails you when a post fails](/docs/notices) where mail is set up, and reminds nobody about posts to make by hand: those wait on **Today**. Look there every day, or have your agent do [the daily check](/docs/agents#the-daily-check).

Results of new posts work differently too. Stump reads those of Bluesky, Mastodon, Facebook and Instagram by itself. On X an agent asks [post by post](/docs/agents#measure-one-published-post), and X charges for each read. A personal LinkedIn profile shows them only if LinkedIn granted your app that permission. For posts made by hand, look on the network.

Cancelling the paid plan does not stop Buffer's queue: posts already scheduled [still go out on the free plan](https://support.buffer.com/article/597-what-happens-when-you-downgrade-to-the-free-plan), except on channels Buffer locks, so empty it first. The free plan shows only the last 30 days of sent posts. (Read on 23 December 2026.)

To go back, or on to another service, see [Take everything to another service](/docs/data#take-everything-to-another-service).

## Run the move as the company's agent

The agent uses its own credential and `stump.data.import`. Importing is a permission of its own, which no agent has at first. The owner presses **Allow imports** beside the agent under **Settings → Agents**, and can stop it there at any time. The agent must act for the owner. An agent connected through Business needs a token with the scope `stump:import`.

1. `import_plan` with `source: "buffer"` and `file: {"name": "buffer.json", "text": "…"}` writes nothing. Send a long file as `gzip` instead of `text`: the file compressed with gzip, in base64 (`gzip -c buffer.json | base64 -w0`). Read `counts`, `warnings`, `rejected` and `changes`, and tell the owner what is rejected. A refusal gives its `reason`. `changes` holds the first 50 changed records; `import_review` with the `plan_id` lists them all, 50 a page.
2. `import_apply` with the `plan_id`. One call writes up to 200 records, about 130 when they are all new, and writes all of them or none. Repeat with a new `idempotency_key` until `done` is true, and only then tell the owner to look: their yes ran the first call only. Planned posts are written first, sent ones last. The last calls fetch pictures, up to 8 a call and only from public https addresses, and check drafts. A year of a thousand posts takes about ten calls. A later file can take more: each record an earlier import wrote is checked against that import, so a call may write fewer records, in smaller batches that are each written whole.
3. `import_status` with the `source` reads back what Stump holds now: how many records are as imported, what changed since, and `pictures.failed` with each post and the reason.
4. To take an import back, call `import_apply` with the `plan_id` and `undo: true` until `done` is true. `kept` names what stayed: a post `edited` or reviewed since, or an account still `in_use` by posts of its own. What stayed is Stump's own from then on, so a repeated undo leaves it. Posts already removed from Buffer's queue have to be put back there by hand.

If a call is cut off, read `import_status` and go on with the same `plan_id`: records already written are not written again. Company policy decides the whole import once, on the first `import_apply`, as sensitive with its number of records. If policy asks the owner, the approval names which saved figures go up, down or away and for how many posts, and **Settings → Import → Waiting to be applied** shows every change. Undo is decided once as destructive. Pause and a withdrawn permission stop the next call, and the pictures a running call has not stored yet.

Then follow [Take over a Buffer queue](/docs/agents#take-over-a-buffer-queue).
