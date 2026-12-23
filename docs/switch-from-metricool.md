Bring planned posts, drafts and past posts from Metricool into Stump, without anything posting twice. The same steps fit Later, a spreadsheet or any other tool without a guide of its own. The company's agent does the work with `stump.data.import`. The owner allows it, empties the old queue and confirms that.

Buffer, Hootsuite, Sprout Social and Brand24 have [guides](/docs) of their own.

## Check first that Stump fits

Stump publishes to X, Bluesky, Mastodon, personal LinkedIn profiles, Facebook Pages and Instagram professional accounts.

Facebook and Instagram go through [the company's own Meta app](/docs/accounts#facebook-pages-and-instagram). The owner makes that app once, and Stump has to run at a public address, because Instagram fetches each picture from it. Do this before you count on moving either: Meta may ask the company to verify itself first. On both, Stump posts text and pictures. It posts no Reels, Stories, videos or first comments, and nothing to a Facebook group.

These stay behind:

- **TikTok and LinkedIn pages.** Stump does not publish to them.
- **The link page** of a profile. Stump has none.
- **Follower history and old reports.** Keep the files.

A company that lives on those keeps the old tool for them. Say so before anything is moved.

## What Metricool gives you

These facts are from Metricool's help pages as search results showed them on 23 December 2026. Check them against the account in front of you.

| In Metricool | What a customer gets |
| --- | --- |
| Planned posts and drafts | **Calendar → three-dots menu → Export CSV**, one file for each brand and date range ([calendar guide](https://help.metricool.com/how-to-manage-your-calendar-in-metricool-xhlbw), [CSV guide](https://help.metricool.com/how-to-schedule-posts-in-batch-with-a-csv-file-3zwxj)). Autolists export on their own |
| Reports | PDF or slides. Numbers have to be read off the page |
| Link page (SmartLinks) | No export found. Copy the links by hand |
| Posts already sent | The calendar can show them. The help pages do not say whether its CSV holds them. The networks' own archives do: see [Bring the past](#bring-the-past) |

The help pages do not publish the CSV's full header. Read the header of the file you have and do not guess. They do say this much: one row can go to several networks, picture addresses are in up to ten columns, dates and times have no time zone, and there is no post ID. Ask which time zone the brand uses.

## Write one posts file

Write everything into one JSON file and import it with `source: "posts"`:

```json
{
  "format": "stump-posts",
  "from": "Metricool",
  "time_zone": "Europe/London",
  "accounts": [
    { "id": "cafe-x", "network": "x", "handle": "harbourcafe" },
    { "id": "cafe-ig", "network": "instagram", "handle": "harbourcafe" }
  ],
  "posts": [
    { "id": "row-14-x", "account": "cafe-x", "status": "scheduled", "text": "Quiz night tonight, 7.30pm.",
      "at": "2027-03-24T08:30", "pictures": [{ "url": "https://example.com/quiz.jpg", "alt": "A chalkboard" }], "campaign": "events" },
    { "id": "row-14-ig", "account": "cafe-ig", "status": "scheduled", "text": "Quiz night tonight, 7.30pm. #quiznight",
      "at": "2027-03-24T08:30", "pictures": [{ "url": "https://example.com/quiz.jpg", "alt": "A chalkboard" }], "campaign": "events" },
    { "id": "x-1900000000000000001", "account": "cafe-x", "status": "sent", "text": "The seal is back.",
      "at": "2026-08-14T09:00", "url": "https://x.com/harbourcafe/status/1900000000000000001",
      "results": { "likes": 341, "reposts": 77 }, "results_read_at": "2027-03-08T09:00" }
  ]
}
```

| Field | What it is |
| --- | --- |
| `from` | The tool's name. Every record, hold and history entry shows it. Use another file and another name for another source, such as `X archive`. Only one plan waits at a time, so apply one file before you plan the next, or put everything in one file and one decision |
| `time_zone` | The zone of every time without an offset of its own |
| `accounts` | `id` is yours to choose. `network` is `x`, `bluesky`, `mastodon`, `linkedin`, `facebook`, `instagram`, or another such as `tiktok` for history. `handle` is the account's name there: for a Facebook Page, the Page's name or its username. Give a LinkedIn page or a Facebook group a network of its own, such as `linkedin-page`, so that only its history comes. Optional: `display_name`, and `instance` for Mastodon. A handle Stump already holds is matched, not added twice |
| `id` | Yours, one for each post and account, and **the same in every later file**. Stump sees a change by it. A row number that moves when someone deletes a row is not lasting: match the rows to your first file and keep their IDs |
| `status` | `scheduled`, `draft` or `sent` |
| `text`, or `parts` for a thread | The words, exactly |
| `at` | When it goes or went out. A draft may have none |
| `pictures` | A list of `{ "url", "alt" }`, at most 1,900,000 bytes each. Up to ten for an Instagram post, which needs at least one: JPEG only, from 4 by 5 to 1.91 by 1. Up to four for X, Bluesky and Mastodon. Facebook takes JPEG, PNG or GIF. Stump fetches public https addresses after the import. For a picture you only have as a file, use `null` as its `url`: the post then waits until you attach the file with `stump.items.media` `attach`. Do that before the owner records the removal, because a later change to the post needs it recorded again |
| `campaign`, `content_warning` | Optional |
| `note` | What a person needs to know, such as a first comment or "ask Priti first". It stays on the post and is never published |
| `url`, `network_id`, `results`, `results_read_at` | For sent posts. `results` holds numbers such as `likes`, `reposts`, `replies`, `impressions`. Leave out a number the tool does not give: missing means unknown, and 0 means none. The ledger keeps no `pictures`, `note` or `content_warning` of a post another tool sent: the preview counts the posts that name them, and you keep the files |

One post to three networks is three posts here. A field Stump does not know is refused, not dropped. The file cannot say that a post is a Reel, a Story or a video, so leave those out of it, and let the old tool or a person post them.

## Bring the past

The old tool's reports end when it goes, so fetch the history before you cancel. Use the networks' own archives:

- **X**: the owner requests an archive under **Settings → Your account → Download an archive of your data**. Posts are in `data/tweets.js`, with `id_str`, `full_text`, `created_at`, `favorite_count` and `retweet_count`. X takes a day or more to prepare it, so ask on the first day. It ends on the day it was made.
- **Bluesky**: the public feed of each account (`app.bsky.feed.getAuthorFeed`) has every post with its counts, and needs no sign-in.
- Posts sent after the archive was made, and before Stump took over, are in neither. Add them as `sent` with their address, or tell the owner about the gap.
- An archive or a report may list posts Stump sent itself. Give each sent post its `url`: Stump keeps the entry it has for that address, and `existing` in the preview names it.

Follower history, link page visits and the old reports do not come across. Keep the report files. Stump does not read new replies on Bluesky to posts the old tool sent, nor new comments on Facebook or Instagram posts it sent, so a person looks at each account's notifications for the first weeks.

## Move in this order

1. **The owner presses Allow imports** beside the agent under **Settings → Agents**, and [connects each account](/docs/accounts). X needs the company's own app keys. Facebook and Instagram need its own Meta app.
2. **Preview** with `stump.data.import` `import_plan`. It writes nothing. Compare `counts` with your own count of the old calendar, and tell the owner every row in `rejected`: a planned TikTok post is named there with its time, and stays in the old tool.
3. **Apply** with `import_apply` until `done` is true. The owner's policy decides the whole import once. Queued posts arrive paused and drafts stay drafts, so nothing goes out yet. The owner can read them on their days in **Calendar**, marked **Paused**. The old tool goes on sending meanwhile.
4. **Read `flags`** on the arrived posts. A weekly post in the same words needs a [repeat window](/docs/agents#plan-from-last-year) shorter than a week. Settle that before you ask anyone to reword.
5. **Export again on the day of the switch**, and send the whole file again with the same IDs. The preview names each change. `warnings` names posts that were in an earlier file and are missing from this one: ask whether they were deleted, and `discard` them here if so. They also name posts the old tool has sent whose copy still waits here: `discard` those copies. Stump does not send them again, but the calendar shows them until you do. A post whose time has passed was most likely sent by the old tool, whether or not its export still lists it: look at the network, then give it `status` `sent` and its address in your file.
6. **The owner deletes the planned posts in the old tool**, for the accounts that moved, and then presses **Settings → Import → Record removal only**. An agent cannot say this for them.
7. **Release** with `stump.calendar.plan` `release_import`: up to 500 posts in one decision. Posts go back to their own times, once. A post whose time has passed waits for you.
8. **Watch the first post go out on each account** in the [ledger](/docs/ledger).

The calls, their limits and Undo are the same as in [Run the move as the company's agent](/docs/switch-from-buffer#run-the-move-as-the-companys-agent) and [Take over a Buffer queue](/docs/agents#take-over-a-buffer-queue). Send `source: "posts"` where those say `buffer`, and read `options.source_post` where they say `options.buffer`.

## When the old tool can go

Tell the owner to cancel when all of these are true:

- every account that moves is connected, and a post has gone out from Stump on each
- no post still waits with the import hold
- the history and the old reports are saved
- the profile links to a page that does not depend on the old tool
- nothing is still planned there for a network Stump does not publish to, nor a Reel, Story or video, or somebody will post it by hand

Metricool's help says a cancelled plan runs to the end of the period already paid, that deleting the account does not stop billing, and that a plan bought through Apple or Google is cancelled there ([managing a plan](https://help.metricool.com/how-to-manage-my-plan-in-metricool-uhija)). Cancel a few days before the renewal date, not on it.

## Go back, or on to another tool

An agent can take everything out with the tools it already has:

- **Planned posts and drafts**: `stump.calendar.plan` `range`, and `stump.drafts.revise` `list` for `draft`, `held`, `paused` and `scheduled`. Write them in the layout of the new tool's own import file. If the CSV once exported from Metricool is still there, use its header.
- **Past posts**: `stump.ledger.search` `export_csv`, and `get` for the results of one post.
- **Pictures**: the originals, from the draft that holds each one.

Every post must have one owner at a time. **Pause** publishing in Stump first. Load the file into the new tool as drafts, take the same posts off Stump's schedule, and only then let the new tool send. Stump keeps the record of approvals and its connections to the networks. They do not move.

To come back later, write one file again and follow the same order as the first move. Keep the ID of each post Stump still holds. Read `warnings` before you apply: they name each post you discarded here on the way out, which stays discarded until the file gives it a new ID, and each one that has gone out from Stump or is on its schedule.
