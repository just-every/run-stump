The ledger is the company's record of everything that went out in its name: posts, threads, replies and hand-off posts.

## An entry

Each entry holds:

- the URL and the network's own id;
- the item it was drafted as (`item_id`) and, for a post Stump published, the images that went out with it, each with its `sha256`;
- the venue, the account and the person;
- the agent that drafted or published it, shown as "agent for person";
- the exact text as posted, the disclosure line and the claims it used;
- the product and campaign;
- the route: published or handed off;
- the time and the state: posted, failed, uncertain, deleted or removed.

A post reads as posted only with the network's own id and URL read back, or, for a hand-off, with the link the named person recorded. An unknown outcome becomes a hold with an owner, and is never retried blindly.

## Corrections

Entries are never overwritten. A correction adds a version, and the original stays readable. A post a venue's moderators removed is marked removed, with the reason, and stays on the record. Removing a post the company's own account made deletes it at the network first; for an agent that counts as destructive and external, so the company's agent policy decides. An entry under legal hold keeps its post at the network while the hold stands, and so does every other entry for the same post. Stump deletes only a post its own publisher recorded: an entry whose network id was corrected is marked removed without a delete at the network.

To correct a wrong post, mark its entry removed, then post the corrected version. A removed post no longer counts as an earlier copy, so the correction is not held as a near-duplicate of it. A correction you wrote while the wrong post was still up stays held until you save it again. A near copy of a post that is still up, or of a send nobody has settled, is held as before.

## Search and history

Search every entry by text or by its assigned `utm_content`, and filter by network, person, campaign, route and state. To see one venue's posts, open one of its entries; an agent can also filter by product. Each venue and each person has a history, newest first. Any filtered view exports as CSV, with each venue, account and product named beside its id. In the CSV, a field that begins with = + - or @ carries a leading apostrophe, so a spreadsheet opens it as the words that were posted, never as a formula.

An imported entry names the tool it came from in `imported`. Through MCP and the action API, `rank_by` puts the best posts of an account and period first. It takes `impressions`, `reach`, `engagements`, `engagement_rate`, `reactions`, `comments`, `reposts`, `quotes`, `saves`, `link_clicks` or `video_views`. Networks name the same result differently, so `reactions` includes likes, `comments` includes replies and `reposts` includes shares. Each post uses its newest reading, imported or Stump's own, and says which name, source and date it has. `from_earlier_report` marks a Hootsuite or Sprout Social figure that the latest report left out. A post without that number is counted in `unmeasured`, never ranked as zero. Results collected with `stump.engagement.read` count only for whom that tool shows them; for anyone else `left_out` says so.

A report from another tool describes the post at the address in the file.
If you correct an entry to point to another post, Stump keeps the imported
figures in the ledger but leaves them out of rankings. With no other reading,
the post goes into `unmeasured`. Check the first version for the original
network ID and URL. Restoring both restores the ranking. On X, a generated
link and a profile link count as the same address when both identify the same
X status and the ID is unchanged. Other URLs must match exactly. Changing the
campaign alone keeps the figures in use.

## Figures a later report leaves out

A later Hootsuite or Sprout Social report, Buffer file or [posts
file](/docs/switch-from-metricool) replaces the figures it holds, zeros and
lower numbers included. Buffer writes 0 where it has no number, so its 0 counts
as left out. A figure it leaves out stays as saved. When the
report changes another figure, the entry lists the kept ones in
`results.from_earlier_report`, also in the CSV export. Read a kept engagement
rate as the rate of the earlier report. It was not worked out from newer
impressions beside it. Reports imported on v0.1.78 or earlier carry no such
list, nor do Buffer and posts files imported on v0.1.80 or earlier.

### A link a later file leaves out

A later Hootsuite report, Buffer file or posts file without a post's link keeps
the saved one. Buffer and posts files keep the network ID too. If a Buffer file
gives only one of the two and it names a different address, Stump leaves the
other empty.

### When a posts file uses a sent post's ID again

Give every post from one tool its own lasting `id` across all accounts. If two
shops post the same words at the same time, use two IDs such as `north-42` and
`south-42`. Keep those IDs in later files. If only the first shop reports 900
impressions, only its post ranks. The other counts as `unmeasured`.

If Stump cannot match a sent post to the entry under its ID, **preview stops
the whole file**. The original entry, its figures and its campaign stay
together. Check the ID and accounts named in the refusal, then preview again.

- For a different post, keep the original ID on the original post. Give the
  new one an unused ID and supply only its own figures and address.
- For a correction on the same account, keep the account ID even if its handle
  changes. Without a matching address, Stump accepts times less than a minute
  apart, or the same words less than a day apart. For history such as TikTok,
  Stump uses the file's account ID. Entries imported on v0.1.81 or earlier
  have only the author's label. If that label changes, supply the matching
  post address as you would for an account correction.
- To correct the account, include the same permanent post `url` or
  `network_id`. The network must be the same and the addresses must agree.
  Stump recognizes different X links to the same status. On Bluesky, a record
  key such as `3kq2z4abcde22` identifies a post only within one profile.
  A bare key works for the same account. To change accounts, both files must
  give the same permanent post link or the same complete AT post URI in
  `network_id`, such as `at://north.invalid/app.bsky.feed.post/3kq2z4abcde22`.

A new post should count as new. If it counts as changed, stop. Counts
include other records such as accounts. For example, a new account can add
one new record while the post replaces an existing entry. The approval
summarizes account corrections with examples of figures that follow the post.
Open **Settings → Import → Waiting to be applied → Show every change** or
page through `import_review` with the plan ID. Compare account target, author,
words, links and figures with the files before approving.

On v0.1.81 a reused ID could even carry a TikTok link across accounts.
[Check earlier imports manually](https://github.com/just-every/run-stump/blob/57a13abb868346464a73fd3f337f257a12c6852e/docs/adapt-stump.md#check-sent-posts-when-updating-from-v0181).
Updating does not repair them. Finish or take back running imports before
switching. Cancel older waiting reviews and preview the file again.

### Restore missing Hootsuite figures

On v0.1.78 or earlier, a Hootsuite report with an empty cell, a dash or no
column for a figure removed the saved one. On v0.1.80 or earlier, so did a
Buffer file or a posts file without the figure. Updating Stump does not bring it
back. If that file was the source's last import, choose **Undo last import** (for
a posts file, an agent calls `import_apply` with `undo` true), then review and
apply the same file again. Otherwise review and apply the
earlier report that has the figure, then the newest report. Check each review
first: an earlier report also puts back its own older figures and words until
you apply the newest one.

A review that updates records and was still waiting when you updated Stump from
such a version is refused at **Apply import**, also when the owner approves an
agent's earlier request. Nothing changes. Cancel it and review the file again. An
import already started on the older version finishes as it was reviewed there,
so finish it before you update and then check its figures.

## X posts in two reports

When Hootsuite and Sprout Social report the same X post ID, Ledger counts it
once. The first import supplies the entry. Apply the second report even if
every post is already in Ledger to keep its evidence. Undoing the second
leaves the first entry alone. If Undo removes the first entry, the other
report supplies its own words, link, date and results. Stump keeps local
corrections and never adds the two sets of figures together.

Older imports may have skipped a shared post. Updating Stump leaves those
imports and their receipts alone. To check an older installation, keep a
backup and the original files, then follow these steps.

1. In **Settings → Import**, finish any work in progress. Cancel a pending
   review only if you mean to discard it. Review the **exact file from the
   latest applied import** for the report you want to keep. An older file
   can contain outdated figures even for a post that stayed in Ledger.
2. Compare the previously skipped X IDs with both reports. Expect a shared
   post if the first entry is still there, or a new post if a completed Undo
   removed it. Other posts should have no updates. Apply this fresh review
   only if the IDs and counts agree.
3. Check the source, words and results in Ledger and its CSV export. Undoing
   the repair returns to the previous state, including any gap. Stump will
   not propose the same repair from the earlier receipt after that Undo.

If the latest file omits the post, the evidence is incomplete, or someone
edited, removed or erased it, stop. Compare the original reports, receipts
and correction history on an isolated copy of the current stores and erasure
history. Keep deliberate removals and erasures in place. If two older
entries already exist, check all affected posts and edits on the copy before deciding
whether to undo the later import and review its file again. Stump never
merges those entries automatically.

Use the updated version for imports and Undo. While an entry is shared,
v0.1.77 expects a separate entry for the second report. It can show a
Sprout Social mismatch or return HTTP 409 for Hootsuite even though the
post is in Ledger. Keep mixed imports isolated and recheck venue rules.

For local inspection only, stop writers, agents, timers and queue reads.
Drain writes and back up again. Use signed v0.1.77 with its matching assets
on an isolated, read-only copy of the current stores and erasure history.
Preserve all later changes, original files, receipts, approvals and stops.
Never restore an older backup over current records, replay work or return to
v0.1.76. If in doubt, repair forward.

## Reports

Open **Ledger → Reports** and choose a date and period. Weeks start Monday and months start on the first day, both in UTC. The report counts published posts, published replies and completed hand-offs once each, including posts that later came down. Group the figures by network, venue, person, product or campaign. Company-wide reports show current venues with no activity as zero counts. Posters see only their own ledger activity. **Export report CSV** downloads the totals and all five breakdowns for the period on screen. Keep an installation archive for a separate recovery drill. Never replace current records to reproduce a report.

## Network engagement

Use the manager calls in [Agents → Measure one published post](/docs/agents#measure-one-published-post) for dated
X and eligible LinkedIn member snapshots through MCP or the signed-in
action API. They attach to the original publishing receipt. A correction
cannot redirect the read. Each snapshot keeps its own source and date.
An unavailable count stays unknown, while an explicit zero stays zero.
Imported statistics, scheduled results and link traffic remain separate.

Likes, reposts and replies of Bluesky, Mastodon, Facebook and Instagram posts
are read once a day for the first seven days. On Facebook they are reactions,
shares and comments. Instagram gives no share count. A post deleted on the
network reads as unknown from that day.

## Link traffic

Open a network-confirmed post to see clicks and known preview hits on Stump short links that carried a verified creative label. Each short code counts once, even if the post repeats it. A destination change keeps old counts with the tag that received them. Counts from before the upgrade on a link that already had several destinations cannot be split reliably. The ledger flags those totals as partial.

With [Vane Stats access](/docs/stack), opening the entry reads visits that started with the post’s content tag across the site’s retained history. The optional signup figure counts visits reaching the named goal. One visit can include several clicks. A click may never produce a measured visit. Direct tagged links have no Stump click counter. Unavailable figures stay blank.

For a hand-off, compare **What went out** with **Prepared draft**. The entry and its CSV keep the **Assigned** label. Under **Link traffic**, check which label Stump measured.

- **Recorded** comes from the links in the words the network returned or the poster supplied. If a directory stripped the tag and no other link matches, the entry gets no traffic figures. If it kept the tag, Vane can report a measured zero.
- **Prepared** means Stump has no such record of the words. A permalink alone can show visits for the prepared label. Those visits cannot tell you whether the member used that link. A zero stays blank until Stump has evidence of the link.

## Signups

Two listings can use the same [link label](/docs/links). Stump withholds individual traffic while they share it, or when one post carries several known tags. A [campaign comparison](/docs/agents#compare-campaign-traffic) counts each eligible tag once.

Suppose the first poster corrects their record to a plain link. The second listing still shows the tag it used, even if Stump assigned it a different one. Its figures cover the label’s history. Check **Versions** and the short link’s earlier destinations before comparing venues. If the uses overlapped, leave the split unknown. Goal visits cannot tell you how many different people signed up or what they paid.

Earlier items keep their original item-based labels. Hand-offs keep the first eight characters of the hand-off ID without hyphens. Stump checks direct links in hand-off text and older posts against the current company domains. New posts published by Stump retain the links recognized at network confirmation.
