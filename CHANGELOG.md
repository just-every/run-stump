# Changelog

## 0.1.82 — 2027-01-02

**Correction to v0.1.81.** We were wrong to say a saved link needed the same account. When a posts file reused a sent post’s ID on another account, Stump could replace the original entry and give the other post its figures or link. In offline examples the wrong X post ranked first with 900 impressions and a TikTok post inherited another account’s link.

**Give each post its own lasting ID across all accounts.** Keep the original ID on the original post. If Stump cannot match a sent post to the entry under that ID, preview now refuses the whole file. For a genuine account correction, supply the same permanent post link or matching network ID. On Bluesky a bare record key can repeat across profiles. Both files need the same permanent link or the same complete AT post URI for an account change.

**Check new and changed counts before approving.** A new post should add an entry. If you see a change instead, stop. Open **Settings → Import → Waiting to be applied → Show every change** or use `import_review`. Compare the account or author, words, link and figures with the source files. The approval now names account corrections and gives examples of figures that follow the post.

**Check past imports by hand.** Updating repairs nothing. Compare the original files with the Ledger and rankings for both accounts, including missing posts. Hold files that reuse IDs. If the affected import is the latest posts import, review the whole batch with the owner before using Undo. Check the original entry, fix the IDs and preview again.

**Updating from v0.1.81.** Finish verified imports already running before switching. Cancel waiting reviews and decline outstanding requests. Preview older updates again on v0.1.82. Older waiting posts reviews that include sent posts and change records cannot start, even with approval. Back up first, switch the Worker and its assets together and refresh open tabs. Keep rer 0.2.282, frozen dependencies and migration 0779. No new migration.

**Going back.** Use signed v0.1.81 with its matching assets and the latest state. Hold affected imports there because the same transfers can happen again. Never rewind, restore an older store or replay work.

**Still open.** “Earlier report” does not identify the file, full change lists disappear once imports start, unattended Claude Code can miss an approval link (check Stump), older setup names may need checking in Settings → Brand and X charges remain estimates.

Checks used fictional offline files at desktop and phone widths. No live export was used.

See [sent post IDs](https://github.com/just-every/run-stump/blob/v0.1.82/docs/ledger.md#when-a-posts-file-uses-a-sent-posts-id-again), [update from v0.1.81](https://github.com/just-every/run-stump/blob/v0.1.82/docs/adapt-stump.md#check-sent-posts-when-updating-from-v0181), [return to v0.1.81](https://github.com/just-every/run-stump/blob/v0.1.82/docs/adapt-stump.md#go-back-from-v0182-to-v0181) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.82/OPERATIONS.md#hosted-worker-recovery).

## 0.1.81 — 2027-01-01

**A later Buffer or posts file no longer erases what it leaves out.** Up to v0.1.80, a later Buffer file, or a posts file made from Metricool, Later or another tool, removed every saved figure it had no number for, and the post’s link and network ID if they were missing. The post could drop out of rankings. They now stay. A kept figure is marked as from an earlier report in review, the Ledger entry, rankings and the CSV. A number, link or ID that is in the file still replaces the saved one. In Buffer files 0 means no number, now also in Buffer’s old format.

**A Hootsuite report without Post URL keeps the saved link.** Up to v0.1.80 it replaced the link with X’s general one.

**An approval says what changes.** When an agent’s import waits for the owner, the request now says which saved figures go up, down or away, for how many posts, with examples. **Settings → Import → Waiting to be applied** lists every change. An agent reads the same list with the new read-only `import_review`.

**Figures and links already replaced do not come back by updating.** Undo that import, then review and apply the file again. If it can no longer be undone, import the earlier file, then the newest one.

**Before updating from v0.1.80,** finish any import that has started, because it completes as it was reviewed. A Buffer or posts review that changes records and still waits is refused after the update, also one that would lose nothing. Nothing changes. Review the file again. Cancel a waiting Hootsuite review too: it can still replace a link. Back up, switch the Worker and its assets together and refresh open tabs. Keep rer 0.2.282, frozen dependencies and migration 0779. There is no new migration.

**Going back.** Signed v0.1.80 with its own assets works on the same current stores. It reads what v0.1.81 wrote and can undo it. The old loss returns there for later files, so apply none. Never restore an old backup over current records or replay work.

**Still open.** “Earlier report” does not say which one. Stump treats a post’s ID in a posts file as lasting, so never use one again for another post. Figures and links carry over only on the same network, when the post has the same time to the minute or the same words within a day. Once an import has started, its full list of changes is no longer shown. An agent in Claude Code without a person present can get an error instead of the approval link when its request waits for the owner. Nothing is written without the owner’s yes, and the request is in Stump. Names replaced during setup on v0.1.79 or earlier still need a check in **Settings → Brand**.

Checks used fictional offline files, desktop and phone views and v0.1.80 on the same stores. No live export was used. There are no known money faults. X charges are estimates and can differ from the bill.

See [figures](https://github.com/just-every/run-stump/blob/v0.1.81/docs/ledger.md#figures-a-later-report-leaves-out) and [links](https://github.com/just-every/run-stump/blob/v0.1.81/docs/ledger.md#a-link-a-later-file-leaves-out) a later file leaves out, [update from v0.1.80](https://github.com/just-every/run-stump/blob/v0.1.81/docs/adapt-stump.md#check-buffer-and-posts-files-when-updating-from-v0180), [go back to v0.1.80](https://github.com/just-every/run-stump/blob/v0.1.81/docs/adapt-stump.md#go-back-from-v0181-to-v0180), [earlier updates](https://github.com/just-every/run-stump/blob/v0.1.81/OPERATIONS.md#update-a-local-installation) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.81/OPERATIONS.md#hosted-worker-recovery).

## 0.1.80 — 2026-12-30

**Keep typing while Stump reads your site.** During setup for runeditrun.com on v0.1.79, the marketing lead typed Run Edit Run and Dial straight away, then saw both names replaced by “Run Edit Run: open source business tools your agent can run” and marked Saved.

Stump now fills only names you leave untouched. A colon followed by a space separates the suggested name from the rest of the title, so this site suggests Run Edit Run. Type a different product name and press Tab. Stump keeps the site link with that product, even if the site answers after you leave the field.

**Check earlier saves.** The update leaves them as they are. Look in **Settings → Brand** for a product named after the page title. If you have one product and one company name, open `/app/setup`, correct each wrong name, press Tab and wait for its saved tick. Reload to check. If you left both fields before the site answered, an older version could save a second product. Check the links and claims with the owner before changing either record.

**Updating from v0.1.79.** Back up first, switch the Worker and its assets together and refresh open tabs. Keep rer 0.2.282, frozen dependencies and migration 0779. There is no new migration. For local inspection only, use signed v0.1.79 with its own assets on an isolated, read-only copy of current stores and erasure history. The overwrite returns there. Never restore an old backup over current records or replay work.

**Import limits remain.** Buffer and posts files replace a post’s whole set of figures. Include every figure each time. A Hootsuite report without Post URL can replace a profile link with a general link to the post. An owner approving an agent’s import sees counts alone. Earlier losses and duplicates still need review.

Checks used a delayed local page at desktop and phone widths. There are no known money faults. X charges are estimates and can differ from the bill.

See [check setup names and return to v0.1.79](https://github.com/just-every/run-stump/blob/v0.1.80/docs/adapt-stump.md#check-setup-names-when-updating-from-v0179), [earlier updates](https://github.com/just-every/run-stump/blob/v0.1.80/OPERATIONS.md#update-a-local-installation) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.80/OPERATIONS.md#hosted-worker-recovery).

## 0.1.79 — 2026-12-30

**A later Hootsuite report no longer erases figures it leaves out.** On v0.1.78 and earlier, an empty cell, a dash or no column for a figure removed the saved one. The figures at risk are any a report can hold, such as impressions, engagements, engagement rate, likes and link clicks. The post could drop out of rankings. An owner approving an agent’s import saw only how many records would change. Stump now keeps the saved figure and names it as from an earlier report. A zero or a lower number that is in the newer report still replaces it.

**Figures already erased are not repaired by this update.** Undo of the import that erased them restores them. If it was the last Hootsuite import, choose **Undo last import**, then review and apply the same file again. Otherwise import the earlier report that has the figures, then the newest one.

**See which figures are older.** Review shows each change in words and lists what it keeps. The Ledger entry, rankings read by an agent and the results column of the Ledger CSV name those figures too. An older engagement rate can sit beside newer counts. It is the rate Hootsuite reported earlier, not one Stump worked out. Sprout Social imports already kept such figures and now name them as well.

**Before updating,** finish any Hootsuite import that has started, because it completes as it was reviewed. A Hootsuite review that updates posts and is still waiting is refused after the update, even if the owner then approves an agent’s earlier request. Nothing changes. Cancel it and review the file again. Switch the Worker and assets together. Keep rer 0.2.282, frozen dependencies and migration 0779. There is no new migration.

**Still open.** Buffer files and posts files from other tools still replace a post’s whole set of figures, so send every figure each time. A Hootsuite report without Post URL still replaces a saved profile link with a general link to the same X post. An owner’s approval of an agent’s import still shows counts, not each figure.

**For local inspection only,** pair signed v0.1.78 with its own assets on an isolated, read-only copy of current stores and erasure history. The loss returns there. A Hootsuite report applied on v0.1.78 again erases figures it leaves out, and Undo of that import brings them back. Never restore an old backup over current records or replay work. If unsure, repair forward.

Checks used fictional offline reports, desktop and phone views and signed v0.1.78 on the same stores. No live Hootsuite or Sprout Social export was used.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [figures a later report leaves out](https://github.com/just-every/run-stump/blob/v0.1.79/docs/ledger.md#figures-a-later-report-leaves-out), [restore missing figures](https://github.com/just-every/run-stump/blob/v0.1.79/docs/ledger.md#restore-missing-hootsuite-figures), [update from v0.1.78](https://github.com/just-every/run-stump/blob/v0.1.79/docs/adapt-stump.md#check-hootsuite-figures-when-updating-from-v0178), [local return](https://github.com/just-every/run-stump/blob/v0.1.79/docs/adapt-stump.md#go-back-from-v0179-to-v0178) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.79/OPERATIONS.md#hosted-worker-recovery). From v0.1.77 or earlier, follow the [earlier steps](https://github.com/just-every/run-stump/blob/v0.1.79/OPERATIONS.md#update-a-local-installation) first.

## 0.1.78 — 2026-12-29

**One X post, one Ledger entry.** On v0.1.77, importing Sprout Social after Hootsuite could count the same post twice. In either order, Stump now matches the X post ID and shows the first report’s words and figures. Review and apply the second report even if it contains only shared posts. Stump saves its evidence separately. If Undo removes the first entry, the other report supplies its own words, date, link and results. Undoing the second import leaves the first entry in place.

**Check older imports before relying on totals.** The update leaves earlier entries and receipts alone. Look for duplicate X IDs in Ledger and count each post once. Check rankings and figures already shared. Undo affects a whole import and keeps local edits. Check every affected entry on an isolated copy before deciding how to reconcile duplicates.

**If an older import skipped a post,** review the identical file from the latest applied import you’re keeping. Compare the previously skipped IDs with both originals. Expect a shared post while the first entry exists. Stump can offer a missing post only when it can verify the earlier import and its completed withdrawal. Apply only the fresh review with no unrelated changes. Keep later edits, removals and erasures. Leave uncertain cases paused for a forward repair.

**A promotion ban replaces old thread directions.** The venue page and agent reads now show the current blocking rule and source. Earlier reasons stay in history. Keep the draft held while promotion is banned. If the venue permits a specific thread again, verify its exact address and choose **Target this thread** in Compose. This saves the same words and draft ID as a new revision. A tone-reviewed post needs fresh review. Stump refuses a stale revision or a different thread. Nothing is approved, scheduled or posted.

**Trace a venue choice from the CSV.** Match the full URL, including paths like `/hall/7` and `/hall/17`. Follow `venue_path` in the original installation to check the rationale, history and current rules. The export includes a revision, reason markers and a promotion snapshot. Private notes, fit reasons, rule evidence and drafts stay in Stump. Import ignores the pointers and grants no permission. Older exports lack them. Keep the original list privately.

**Before updating,** preserve drafts before any queue, Today or Hand-offs read on v0.1.76 or earlier. A read on v0.1.76 can cancel a later save. Resolve pending reviews deliberately. Stop writers, agents, timers and queue reads, drain writes and back up current records and erasure history. Switch the Worker and assets together, then refresh clients and agent tools. Keep rer 0.2.282, frozen dependencies and migration 0779. There is no new migration. The earlier Base comparison found 55 matching files outside the copy records, unchanged since v0.1.76.

**For local inspection only,** stop writers, agents, timers and queue reads again. Pair signed v0.1.77 with its own assets on an isolated, read-only copy of current stores and erasure history. Keep all later changes, original reports, approvals, receipts and stops. While an entry is shared, v0.1.77 can show a Sprout mismatch or return HTTP 409 for Hootsuite. Keep mixed imports isolated and recheck venue rules. Never restore an old backup over current records, replay work or return to v0.1.76. If unsure, repair forward.

Checks used fictional imports and venues, desktop and phone views and isolated older versions. No live posting, provider account, hosted recovery or visitor measurement was tested.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [mixed imports](https://github.com/just-every/run-stump/blob/v0.1.78/docs/adapt-stump.md#check-mixed-x-imports-when-updating-from-v0177), [held posts](https://github.com/just-every/run-stump/blob/v0.1.78/docs/adapt-stump.md#check-held-venue-posts-when-updating-from-v0177), [venue decisions](https://github.com/just-every/run-stump/blob/v0.1.78/docs/venues.md#revisit-a-venue-decision), [agent steps](https://github.com/just-every/run-stump/blob/v0.1.78/docs/agents.md#revisit-a-held-venue-post), [update from v0.1.76](https://github.com/just-every/run-stump/blob/v0.1.78/docs/adapt-stump.md#protect-drafts-when-updating-from-v0176), [local return](https://github.com/just-every/run-stump/blob/v0.1.78/docs/adapt-stump.md#go-back-from-v0178-to-v0177) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.78/OPERATIONS.md#hosted-worker-recovery).

## 0.1.77 — 2026-12-29

**Back up drafts before opening Today or Hand-offs.** On v0.1.76, reading the queue or a brief can run a lapse at the due time or a hold’s review date. If the hand-off recorded no draft revision, a later save can look checked and expiry, reassignment or **Skip** can cancel it. Close clients, stop writers, agents, publishing, timers and retries, drain writes and preserve the current store, revisions and files first. Check with the member what they copied and what actually went out.

**A later save now stays editable.** Suppose you typed a draft into a hand-off and then saved it again in Compose. Without a recorded revision, the hand-off covers only revision 1 with matching words. Saving revision 2 withdraws the checked copy, tagged link and downloads, even if you kept the same words or only changed a picture. Expiry, reassignment and Skip can still cancel a matching first draft or the exact revision named in a job. They leave newer drafts alone. The update cannot reopen a draft already cancelled.

**Resolve the original job.** Stop using earlier copies. A personal hold keeps its reason and review date. Old words may remain visible for review only. If the member posted, have them record the existing link. A receipt can keep the prepared words even when the revision or posted text is unknown. If unsure, keep delivery paused. Only skip a withdrawn job with a reason once the member confirms nothing went out. Check the draft ID and revision again. A job moved to the next slot can still reserve it. Tone approval, release and preparation are separate steps.

**You can now reopen imported venues in local development.** Choose **Plan draft turns** to open Compose with that venue selected. **Why it matters** keeps line breaks when you read or edit it. Keep the original CSV because the venue summary export still omits this field.

**Connect your own agent.** Skip the Claude Code command on v0.1.76 or earlier. Stop any key used that way or exposed in a terminal immediately. On the updated **Settings › Agents** page, choose **Let your own agent in**. **Look only** is enough to compare listings. Run the whole Claude Code block in interactive Bash or zsh with stty. Wait for the hidden prompt, then paste the key separately. Protect the page, Codex settings and backups.

**Replacing a key creates a new agent.** Check pending work and access. Apply any named rules and limits to the new ID before connecting. Match the name under **Keys** and the address in your client. Stop the old key in Stump and remove its client entry separately.

**Check the link that went out.** In **Ledger**, compare **What went out** with **Prepared draft**. The entry and CSV keep the assigned label. **Recorded** follows the words the network returned or the poster supplied. A stripped tag gets no figures. A retained tag can show zero visits. If two listings shared a tag and one corrects its record to a plain link, count the tag once on the remaining listing. Earlier shared visits cannot be split between venues.

A permalink alone leaves the words unknown. A **Prepared** label can still show visits from elsewhere. Restart campaign comparisons after a correction, version switch or rejected continuation. Check dates, time zone and coverage. Visits reaching a signup goal cannot establish unique signups or revenue.

**Switch the Worker and assets together.** Keep rer 0.2.282, frozen dependencies, migration 0779, decisions, reservations and holds. There is no new migration. The full Base comparison still flags 55 matching files outside the copy records, unchanged since v0.1.76.

**To go back locally,** stop and back up again. Use signed v0.1.76 with its own assets on the same current store. Keep affected hand-offs away from old readers, writers and timers. If you cannot isolate them, stay on v0.1.77. Keep the verified connection. Check text, tags and redirects manually because v0.1.76 can credit stripped tags, hide zero visits or miss a tag still in use. Never rewind or replay.

Local checks included upgrades from v0.1.62 and v0.1.76 with fictional drafts, phone and desktop views, key prompts and simulated analytics. No live posting, client setup, hosted recovery or visitor measurement was tested.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [upgrade](https://github.com/just-every/run-stump/blob/v0.1.77/docs/adapt-stump.md#protect-drafts-when-updating-from-v0176), [hand-offs](https://github.com/just-every/run-stump/blob/v0.1.77/docs/handoffs.md#when-a-saved-draft-changes), [setup and replacement](https://github.com/just-every/run-stump/blob/v0.1.77/docs/agents.md#replace-or-retire-a-key), [directory posts](https://github.com/just-every/run-stump/blob/v0.1.77/docs/adapt-stump.md#check-directory-posts-when-updating-from-v0176), [agent checks](https://github.com/just-every/run-stump/blob/v0.1.77/docs/agents.md#check-a-directory-listing), [local return](https://github.com/just-every/run-stump/blob/v0.1.77/docs/adapt-stump.md#go-back-from-v0177-to-v0176) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.77/OPERATIONS.md#hosted-worker-recovery).

## 0.1.76 — 2026-12-28

**An agent can now tell whether a hand-off already reserves a saved post.** A venue may require a member to write their own words. In that case a brief can reserve the post without showing a hand-off on the draft. Read that draft by ID with `stump.desk.read draft` or `stump.drafts.revise get`. Both now return `delivery_reserved`. Access to the job stays the same.

**If it’s true,** check the existing job with someone who has access. Even after a new save withdraws the old words, a held job can still reserve the draft. Check what the member actually posted before skipping an unposted job. Read the draft again after any change. A false result only means no hand-off reserved that ID at the time of the read. All other checks still apply.

**To find a returned post,** match the ID and revision in **Compose → Drafts**, even when two posts read alike. The tone review line shows whose turn it is. The writer can read the feedback, revise the words and request review again. Earlier decisions stay with the words they covered. **Refresh review** reads Stump only. It cannot bring in an outside approval.

Tone review remains optional. On a held draft, an editor, admin or owner who neither saved the revision nor requested review must approve the tone. An editor, admin or owner must then release that revision. Neither step creates a job. Prepare the hand-off separately.

We tried this with fictional drafts in local browsers at desktop and phone widths and through the agent tools. We switched the same local store to v0.1.75 and back. We did not test a hosted installation or a connected account. Nothing was posted.

**Before updating,** finish edits, settle approvals, close tabs, pause agents and publishing, suspend jobs, drain writes, reconcile the queue and back up. Keep rer 0.2.282 and the frozen dependencies. Update the Worker with its matching assets and reload clients. There is no new migration or settings change.

**Going back to v0.1.75** keeps reviews and hand-offs on the same store. Preserve migration 0779. The reservation field disappears and the return instructions are less specific. If you see neither a field nor a job, the reservation is unknown. Keep that work paused until you reconcile it. Never replay an uncertain request.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [upgrade and rollback](https://github.com/just-every/run-stump/blob/v0.1.76/docs/adapt-stump.md#check-a-saved-post-when-updating-from-v0175), [Compose](https://github.com/just-every/run-stump/blob/v0.1.76/docs/compose.md#hand-the-saved-post-to-its-member), [agent hand-offs](https://github.com/just-every/run-stump/blob/v0.1.76/docs/agents.md#hand-off-a-saved-post) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.76/OPERATIONS.md#hosted-worker-recovery).

## 0.1.75 — 2026-12-28

You can now keep a member’s post out of the hand-off queue while someone checks the tone. In **Compose**, choose **Draft for a member** and tick **Hold for tone review** before saving. Leave it unchecked to hand off as usual.

**Choose the hold when you save.** A comment asking someone to wait still lets them prepare the post. You can request a review later if the draft is free, but someone can get there first. A tone hold cannot recall a job. People who could read the draft can still read it.

**For a held post,** an editor, admin or owner who neither saved the revision nor requested the review reads the exact words in Compose. They explain their decision and choose **Approve tone** or **Request tone changes**. An agent can request the review and read the result. Only people decide and release.

**Approval keeps the post out of the queue.** An editor, admin or owner, including the reviewer, must choose **Release revision**. That makes the revision available for the usual checks. It creates no job, sends no message and schedules nothing. Prepare the saved draft separately. Venue rules, duplicate checks, shared limits and manual holds still apply.

**A new revision needs a new review** on that draft, even if you restore the same wording. Earlier reviews keep the words and feedback together. Editing a reviewed post in the brief withdraws the checked copy. Check whether anyone posted it before skipping an unposted job and preparing a replacement. Stump cannot recall copies already taken.

We tried this with fictional members and posts through the agent tools and in local browsers at desktop and phone widths. We tested competing requests, a form opened before a hold, and a restart with reviews in progress. We also opened the same store in v0.1.74 and returned to v0.1.75. We did not test a hosted installation or a live network. Nothing was posted.

**Before updating,** settle waiting approvals, finish edits, close tabs, pause agents and publishing, suspend jobs, drain writes, reconcile the queue and back up. Keep rer 0.2.282 and the frozen dependencies. Migration 0779 adds an empty review table. Existing drafts and jobs stay as they are. Update the Worker and its matching assets together, then reload every tab. Ask again if a waiting agent approval no longer matches the revision and its review.

**Keep v0.1.74 read-only if you go back.** We confirmed that it can put a held draft in the queue. Stop all writers and jobs. Keep the table and every review, including approvals waiting for release. Use the older version only in isolation. Return to v0.1.75 or a fixed successor and check the reviews and queue before anyone writes again.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [upgrade and rollback](https://github.com/just-every/run-stump/blob/v0.1.75/docs/adapt-stump.md#go-back-from-v0175-to-v0174), [Compose](https://github.com/just-every/run-stump/blob/v0.1.75/docs/compose.md#hand-the-saved-post-to-its-member), [agent hand-offs](https://github.com/just-every/run-stump/blob/v0.1.75/docs/agents.md#hand-off-a-saved-post) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.75/OPERATIONS.md#hosted-worker-recovery).

## 0.1.74 — 2026-12-27

You can now hand a post you already saved in Compose to the person who will post it, and your agent can prepare that for you. In v0.1.73 the venue form asked you to paste the words again, which made a second draft at revision 1. An agent could name the saved draft, but a policy that blocks steps kept for a person also blocked the preparation, although nothing left Stump. The hand-off now uses the draft you reviewed, with the same ID, revision, history, comments and return reasons.

**To hand off a saved post,** open it in **Compose** or **Draft plan** and choose **Hand off saved draft**, or open the venue and pick it under **Saved drafts**. Each place names the person and shows the draft ID and revision, so you can tell two posts with the same words apart, also on a phone. For a new post, **Draft for a member** in Compose saves it for a named person and venue first. The member finds the job under **Hand-offs** and posts by hand. Stump sends no message and schedules nothing.

**Saving the draft again withdraws the hand-off.** A changed picture or date counts, even when the words stay the same. The member then sees that the draft was withdrawn and can no longer copy it or download its files. Stump cannot recall a copy already on someone’s device. Skip the old hand-off with a reason, then hand off the new revision.

**Read your agent policy before you update.** Preparing or editing a hand-off and preparing a Show HN kit now count as standard work, because they stay inside Stump. If your policy asks or blocks only on gated steps, agents no longer stop there before preparing one. Your rule for standard work decides, and there is no separate rule for hand-offs. A join application is still gated. The member still posts, and the maker still writes and submits a Show HN. A draft written by your AI provider still counts as external. Roles, scopes, Pause and Stop work as before, and the update does not edit your policy.

**Both ends of a duration are now checked.** With 13 minutes as the claim and its proof, “8–13 minutes” used to pass. Now the 8 is flagged, and so is the 18 in “13–18 minutes”. **Fix claim** selects that exact number, even with “18 cards” in the same sentence. The check still misses some wording. “Between 8 and 13 minutes” and “8 or 13 minutes” pass, and so can 11 minutes where the record says 11 hours. Compare the count, the time and the unit with the original record before you ask anyone to review the tone. A post that is already scheduled keeps its saved result until it is checked again.

**Some hand-offs are not tied to a revision.** These are the ones that start from new text and the ones prepared in an earlier release. Skipping one cancels its draft, newer words included, so copy those words first. A venue that bans AI-written text still takes only a brief.

We tested with invented people, venues and posts, in a local browser at phone and desktop widths and through the agent tools. The policy allowed standard work, asked about money and blocked gated steps. We also opened the same data in v0.1.73 and came back. We did not test a hosted installation, a connected account or a network. Nothing was posted.

Before updating, settle waiting approvals and note the open hand-offs. A hand-off approval requested in v0.1.73 is refused afterwards, because a request now names the draft and its revision. Ask for a new one. A request that was blocked before may now run if an agent repeats it, so check **Hand-offs** first. Finish pending work, close Compose, pause editing, agents and publishing, drain jobs and back up. Keep rer 0.2.282 and the frozen dependencies. Update the Worker and its matching assets together, then reload every open tab. There is no migration or settings change.

**Going back to v0.1.73** keeps your drafts and hand-offs in the store, but that version does not know which revision a hand-off covers. A later save does not withdraw it, and skipping it cancels the draft with its newer words. Keep hand-offs and their drafts read-only there.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [upgrade and rollback](https://github.com/just-every/run-stump/blob/v0.1.74/docs/adapt-stump.md#go-back-from-v0174-to-v0173), [Hand off a saved post](https://github.com/just-every/run-stump/blob/v0.1.74/docs/agents.md#hand-off-a-saved-post), [Hand-offs](https://github.com/just-every/run-stump/blob/v0.1.74/docs/handoffs.md), [Numbers against their proof](https://github.com/just-every/run-stump/blob/v0.1.74/docs/brand.md#numbers-against-their-proof) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.74/OPERATIONS.md#hosted-worker-recovery).

## 0.1.73 — 2026-12-27

When a reviewer returns a draft that is linked to a channel, the reason now stays with the revision they read. Before this release, sending the corrected draft for review again removed it. Suppose revision 1 came back because the west door is closed, and revision 2 because the opening moved to Sunday. With revision 3 waiting for review, the author and another editor can now reopen both reasons, each under the words it was about.

**To read them,** open the draft from **Compose, Drafts** and choose **Earlier change requests**. For a post with variants, choose **View revision history** for the account first. Each variant keeps its own reasons. **Compare returned revision** shows those words beside the current draft. To follow two rounds, pick both returned revisions under **Revision history**.

**An old reason is not a decision on the current words.** The latest revision has its own review and still needs its own sign-off. The draft stays with its author. Who may review, sign off, schedule or post has not changed.

The contributor who owns the draft can read its earlier reasons, and so can editors, admins and the owner. Other people do not see them in the draft, its comparisons or the list. As before, any contributor can read the reason on the current review until the draft changes. Replies to picture edits and scheduling no longer carry the saved reasons of a linked draft.

**A reason that an earlier release removed cannot be recovered.** Stump then says it is no longer available and does not guess. If the latest reason was still there when you updated, Stump keeps it when the draft goes for review again.

**Some reasons still have no history.** That covers posts that are held or marked ready, and threads without an account. Save those reasons privately with the revision number before you send the post for review again. If you let an import replace a draft, its saved reasons go too. Inline comments, alternates and talking points still work only on a single draft post without an account, and stay separate from formal reasons.

The [guide to the claim check](https://github.com/just-every/run-stump/blob/v0.1.73/docs/brand.md#numbers-against-their-proof) wrongly said that a matching number was as good as its proof. If a saved claim says 10 minutes and its proof note says 12, both numbers match, even though the note supports only 12. The guide now says so and explains how to check the original source. If you cannot tell which number is right, leave it out. The check itself has not changed.

We tested author and editor views with invented drafts on standalone posts, linked posts and variants, in a local browser at phone and desktop widths. We also opened the same data in v0.1.72 and came back. We did not test a hosted installation, a connected account or a network. Nothing was posted.

Before updating, copy any current return reasons privately with their revisions. Finish pending work, close Compose, pause editing, reviews and publishing, drain jobs and back up. Keep rer 0.2.282 and the frozen dependencies. Update the Worker and its matching assets together, then reload every open tab. There is no migration or settings change.

**Going back to v0.1.72** keeps your drafts and saved reasons in the store but hides the reasons on linked drafts. Keep those drafts read-only there. Sending one for review can remove a reason written in v0.1.72, and the reply to a picture edit or a scheduling request can contain the saved reasons.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [upgrade and rollback](https://github.com/just-every/run-stump/blob/v0.1.73/docs/adapt-stump.md#go-back-from-v0173-to-v0172), [Sign-off before posting](https://github.com/just-every/run-stump/blob/v0.1.73/docs/team.md#sign-off-before-posting), [Hand over an unsent draft](https://github.com/just-every/run-stump/blob/v0.1.73/docs/compose.md#hand-over-an-unsent-draft) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.73/OPERATIONS.md#hosted-worker-recovery).

## 0.1.72 — 2026-12-27

When you switch campaign in Ideas, the last campaign’s cards no longer stay on screen while the new ones load. Suppose “Paper week” says fold once and “Paper week return” says fold twice. In v0.1.71 you could choose “Paper week return” and still see “Fold once” until the answer arrived. Only the campaign name on the card showed that it was old. If the request failed, the old card stayed. The same happened with the other filters and when you changed page, on both the Board and the List.

**Stump now tells you what you are looking at.** “Loading ideas…” means the answer has not arrived. “No ideas match these filters” appears only once Stump has checked. If a request fails, the cards go away and you get the reason with a **Retry** button. The page buttons return when the page has loaded.

**“Checking matches…” means the list may be incomplete.** When you add a filter and every card already on screen fits it, those cards stay while Stump checks for more. Wait for the count, such as “Showing all 3 matching ideas”, before you decide that you have seen everything. If it says “Showing ideas 1–24 of 60”, go through the other pages too.

**Wait for the confirmed matches, then read the whole card and its campaign before you act.** A match only means the idea fits your filters. It does not mean anyone approved the instructions. An idea in Shaping is still being worked on, so ask its owner if you are unsure. Two ideas with the same title and product still share a heading, so compare the owner, campaign, tags, notes, links and pictures.

The Board leaves out dropped ideas. Choose **List** to find them. When the Board has no matches it shows the message without empty columns. Finish a drop reason or a card action before you change a filter or page, because an unsaved reason goes when its card does. An idea open for editing stays open when the filters change, so check its title before you save.

Nothing about your saved ideas, headings, drafts or agent tools has changed. Compose works as it did in v0.1.71. Finish or cancel an open comment, alternate or talking point before you change the product or pictures. Unsaved notes and post text live only in the current tab, so copy them privately and wait for **Saved** before you leave. If you lose the reply to a save, check the saved work and history before saving again. Run Checks on the saved revision for the final counts, especially after changing a link, and compare every number with its original proof.

We tested the change in a local browser at desktop and phone widths with invented ideas, on the Board and the List. That included slow, failed, repeated and out of order answers. We did not test a hosted installation, a connected account or a network. Nothing was sent.

Before updating, finish pending work, close Ideas and Compose, pause editing, reviews and publishing, drain jobs and back up. Keep rer 0.2.282 and the frozen dependencies. Update the Worker and its matching assets together, then reload every open tab, because an old tab can still show the wrong campaign’s directions. There is no migration or settings change.

**Going back to v0.1.71** on the same store keeps your ideas and drafts and brings the old cards back while you switch. There, check the campaign on every card, and never act on one that differs from your filter.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [upgrade and rollback](https://github.com/just-every/run-stump/blob/v0.1.72/docs/adapt-stump.md#go-back-from-v0172-to-v0171), [Compose notes](https://github.com/just-every/run-stump/blob/v0.1.72/docs/compose.md#leave-a-reason-for-the-next-editor) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.72/OPERATIONS.md#hosted-worker-recovery).

## 0.1.71 — 2026-12-27

Ideas with the same title now show their product in the heading. Suppose you have two ideas called “Autumn paper guide”, one for Juniper Text and one for Cedar Board. Their headings now read “Autumn paper guide · Juniper Text” and “Autumn paper guide · Cedar Board”, on both the Board and the List. Before this release both headings said only “Autumn paper guide”, and in our trial an AI reader first chose the wrong paper.

**The card’s accessible name matches its heading,** so assistive technology that moves by heading or by article gets the product too. An idea without a product shows its title alone. If the product and the title are the same words, they appear once. The owner and campaign stay on the line below.

**Two ideas with the same title and the same product still look alike in the headings.** Read the whole card before you edit, move, drop or create a draft from an idea. Compare its owner, campaign, tags, notes, links and pictures. If you still cannot tell which one you need, ask its owner. Do not guess. The buttons have the same names on every card, so check which card you are in first.

Nothing about your saved ideas, filters, drafts or agent tools has changed.

Compose works as it did in v0.1.70. Finish or cancel an open comment, alternate or talking point before you change the product or pictures. Unsaved notes and post text live only in the current tab, so copy them privately and wait for **Saved** before you leave. If you lose the reply to a save, check the saved notes and history before saving again. Run Checks on the saved revision for the final counts, especially after changing a link, and compare every number with its original proof.

We compared the old and new headings in a local browser at desktop and phone widths with invented ideas, including long names, missing products and cards in a different order. We read the names the browser gives to assistive technology. We did not listen to a live screen reader, and we did not test a hosted installation, a connected account or a network. Nothing was sent.

Before updating, finish pending work, close Ideas and Compose, pause editing, reviews and publishing, drain jobs and back up. Keep rer 0.2.282 and the frozen dependencies. Update the Worker and its matching assets together, then reload every open tab, because an old tab keeps the old headings. There is no migration or settings change.

**Going back to v0.1.70** on the same store keeps your ideas and drafts and brings back headings without the product. Read the full card there before acting on an idea.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [upgrade and rollback](https://github.com/just-every/run-stump/blob/v0.1.71/docs/adapt-stump.md#go-back-from-v0171-to-v0170), [Compose notes](https://github.com/just-every/run-stump/blob/v0.1.71/docs/compose.md#leave-a-reason-for-the-next-editor) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.71/OPERATIONS.md#hosted-worker-recovery).

## 0.1.70 — 2026-12-27

Compose now waits for you to finish a comment, alternate or talking point before you change the product, save alt text or remove a picture. Previously those changes could erase the open note and leave the post locked. Save or cancel the note to return to the post. These notes are available on a single draft post with no account attached.

**The note is read-only while it saves.** If you save “Wednesday at 4” and then learn the time is 6, wait for the save to finish. Reopen the talking points, change the time and save again. A comment stays on its revision. Adding an alternate or changing the talking points creates a new revision.

If another editor saves first, compare the two revisions, even when the post reads the same. Choose **Continue on revision** only if your note still fits, then save it separately. If someone already replaced the same comment, you can keep yours as a new comment.

**If you lose the reply, check before saving again.** Choose **Check latest revision** and read the saved notes and history. If your change is there, **Cancel** closes the form and keeps the saved work. If you cannot confirm what happened, keep a private copy and leave the save unresolved. Compose does not resend it automatically.

Unsaved notes and post text live only in the current tab. Copy them privately and finish editing before leaving or reloading. You can still type in the post while the post saves. Move out of the field again to save the later words, then wait for **Saved** and check the revision.

Counts still follow typing for X, Bluesky, Mastodon, LinkedIn, Facebook and Instagram. **After link tags** includes the saved tags. **Before link tags** means the count may change on save. Run Checks on the saved revision, especially after changing a link. Stump saves up to 25,000 characters per draft field even where the network allows more. Counts cannot guarantee acceptance.

Check numbers against the original proof. Checks can match either the claim or its proof when the two disagree. Correct both together. Formal return reasons have a history only on a single draft post without an account. Save other reasons privately with the revision.

Local browser checks used fictional drafts at desktop and phone widths, including interrupted saves, competing edits and a return to v0.1.69 on the same store. No hosted installation or live provider was tested. Nothing was sent.

Before updating, finish pending work, close Compose, pause editing, reviews and publishing, drain jobs and back up. Keep rer 0.2.282 and the frozen dependencies. Update the Worker and its matching assets together, then reload every open tab. There is no migration or settings change.

**Going back to v0.1.69** on the same store brings back the lost note and locked post after product or picture changes. It can also lose edits typed while a note is saving. Keep editing paused there and return to a fixed version before resuming.

There are no known money faults. X charges shown in Stump are estimates from your price table and can differ from the bill.

See [Compose notes](https://github.com/just-every/run-stump/blob/v0.1.70/docs/compose.md#leave-a-reason-for-the-next-editor), [upgrade and rollback](https://github.com/just-every/run-stump/blob/v0.1.70/docs/adapt-stump.md#go-back-from-v0170-to-v0169) and [hosted recovery](https://github.com/just-every/run-stump/blob/v0.1.70/OPERATIONS.md#hosted-worker-recovery).

## 0.1.69 — 2026-12-27

You can keep typing in Compose while a save finishes. Before this release, words typed just after a save could vanish when the page caught up. On an X draft of 278 characters, adding one letter, moving out of the field and quickly adding another lost the second letter. Now it stays, and moving out of the field again saves it as the next revision.

**Unsaved** means the words are only in this tab. Move out of the field to save them, then wait for **Saved** and check the revision number before you leave. If you move out several times during one save, Compose keeps the last text you left there.

If someone else saves first, or the connection drops before Stump answers, your words stay in the field and nothing is sent again by itself. Compose shows the saved version below yours. Compare the two, then choose **Save as revision** or **Use saved text**. Scheduling, queueing, discarding, restoring and review controls wait until every edit on the page is saved, including the shared post and its variants.

Counts now follow your typing for X, Bluesky, Mastodon, LinkedIn, Facebook and Instagram, and show what is over before you save. **After link tags** includes the tags Stump adds to your own links. **Before link tags** means the total can change on save, for example after you add or change a link. Check the count again on the saved revision.

Stump saves up to 25,000 characters in one draft field, even for Facebook, whose own limit is higher. A longer paste stays in the field so you can shorten it, and it cannot be saved until you do.

**Unsaved words do not survive a reload or a closed tab.** Keep a private copy of anything you cannot retype. A count is not a promise that a network will accept the post.

Finish or cancel an open comment, alternate or talking points form before you change that draft's product or pictures. The change closes the form without saving it and can leave the text field locked. Copy any unsaved text and reload the page to unlock it.

Two earlier limits remain. The history of return reasons still covers only a single draft post with no account attached, so save other reasons privately with their revision. And when a claim's recorded wording and its proof give different numbers, Checks can match either one. Correct the claim and its proof together, and compare every number with the proof yourself.

We tested Compose in a local browser at desktop and phone widths with invented drafts, including competing edits and a lost reply, and opened the same drafts in v0.1.68. We did not test this release hosted. No real account or network was used and nothing was sent.

Save your work and close every Compose tab before updating, let pending saves finish and back up. Update the Worker and its page files together, then reload every tab, because an old tab still has the old fault. There is no database migration or change to settings. You can go back to v0.1.68 on the same data, but that brings back the lost edits. Pause editing there and return to a fixed version.

There are no known money faults. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Keep your latest words](docs/compose.md#keep-your-latest-words), [Counting](docs/compose.md#counting) and [the way back](docs/adapt-stump.md#go-back-from-v0169-to-v0168). Keep rer 0.2.282 and the frozen lock. Follow OPERATIONS.md for backup and hosted recovery.

## 0.1.68 — 2026-12-27

When a reviewer returns an unsent draft, the reason now stays with the revision they read. Correct the draft, send it for review again, and the earlier reasons are still there. A second editor can open the draft and see why each version came back.

Open the draft from **Compose, Drafts** and choose **Earlier change requests**. The reasons are listed oldest first, each with its revision and date. **Compare returned revision** shows those words beside the current draft. To follow two rounds of feedback, compare the two returned revisions under **Revision history**.

These formal reasons are separate from comments. Adding or replacing a comment does not change them. Restoring an earlier revision makes a new one, and each reason stays on the revision it was given for. An earlier reason says nothing about the current text, which has its own review status and still needs its own human review.

**An overwritten reason cannot be recovered.** Earlier releases kept only the latest one. For an older return whose reason is gone, Stump says it is no longer available and does not guess from comments or wording.

**This works for a single draft post with no account attached.** For any other post, including threads, posts with an account, and posts that are held or marked ready, Stump still keeps no history of the reasons. Save those privately with the revision number before you change the post or send it for review again.

The guide to ranked findings promised a passage around every matched term. An opened finding shows two passages at most, so a matched term can be missing from them. The guide now says so and explains how to check the original. Ranking itself has not changed.

Who can review, and what review allows, is unchanged. Nothing here approves, schedules, posts or sends anything, or notifies anyone.

We tested the draft screen and the agent tools on local copies with invented drafts, and opened the same drafts in the version before this change and came back. We did not test this release hosted, and no real account or network was used.

Pause editing and back up before updating. There is no database migration or change to settings. You can go back to v0.1.67 on the same data. It keeps the saved reasons but does not show them, and sending a draft for review there can overwrite the latest one. Return to v0.1.68 before you edit or review again.

There are no known money faults. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Hand over an unsent draft](docs/compose.md#hand-over-an-unsent-draft), [Sign-off before posting](docs/team.md#sign-off-before-posting) and [the way back](docs/adapt-stump.md#go-back-from-v0168-to-v0167). Keep rer 0.2.282 and the frozen lock. Follow OPERATIONS.md for backup and hosted recovery.

## 0.1.67 — 2026-12-27

Another editor can now pick up an unsent draft and see how it got there. Open it from **Compose, Drafts**. Under the text you see which alternate was chosen and when, the talking points, and the comments with the revision each one was written on.

Add an alternate, choose one, change the talking points or leave a comment. Two alternates can have the same label or the same words and still be told apart. Replace a comment and the old one stays readable, marked as superseded. No one is notified.

Restore an earlier revision and Stump saves its words as a new revision. It keeps the choice recorded then and the time it was made. Today's talking points stay, and every comment stays on its own revision. Check the dates in the restored words against the talking points.

In the list of drafts, posts that start with the same words now show where they differ. Comparing two long revisions uses much less memory.

This works for a single draft post with no account attached. The notes are not shown once the post is marked ready or has an account. Older drafts show no choice where none was recorded, even if the words match an alternate. Adding or choosing an alternate, changing the talking points or restoring makes a new revision, and that releases a chosen draft turn. A comment does not. Nothing here schedules, sends or approves a post, or records which alternate was published.

**Copy the reason when a post is returned from sign-off.** This is separate from the new comments, and it was already so before this release. The reason under **Changes requested** is shown only until the draft changes, and sending the post for review again removes it. Before you change the draft, save the reason privately with its revision number.

We tested the draft screen and the agent tools on local copies with invented drafts. We also edited such a draft on v0.1.66 with the same data and came back. We did not test this release hosted or through a signed-in browser, and no real account or network was used.

Back up before updating. There is no database migration or change to settings. You can go back to v0.1.66 on the same data and all records stay, but Compose there does not show the new history. Pause editing first, and return to v0.1.67 before you work on these drafts again.

There are no known money faults. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Hand over an unsent draft](docs/compose.md#hand-over-an-unsent-draft) and [the way back](docs/adapt-stump.md#go-back-from-v0167-to-v0166). Keep rer 0.2.282 and the frozen lock. Follow OPERATIONS.md for backup and hosted recovery.

## 0.1.66 — 2026-12-27

If saving a draft sheet stops halfway, open **Compose, Draft plan** again and preview the same file. The drafts already saved show as Kept, with their current words, date and note. Save the ones still marked New. The order of the rows no longer matters.

A row whose draft was discarded now shows as a Conflict. In v0.1.65 it looked new and took a turn in the forecast, so the dates of other drafts could be wrong, and then saving it was refused. The same applies to a row whose draft was marked ready or scheduled. Leave the old row out. For a separate draft, use a new reference and change the note, date or text.

Two new references for the same row are both held back until you keep one. A saved row with a different reference is a conflict too. The good rows around them still save.

If someone changes the plan while your sheet is saving, or an answer gets lost, Stump checks the sheet again and shows what is saved now.

**Next draft** now names the product that really has the next turn. Filter by week to see which later drafts could move into it. When a venue's rules change, its drafts show the old and new rules side by side and take no turn until you check them again.

A turn is still only a plan. It reserves no time, schedules nothing and sends nothing. You check a venue's written instructions and templates yourself.

We ran this in a local copy with invented people, products and venues. No real account or network was used.

Back up before updating. There is no database migration or change to settings. You can go back to v0.1.65 on the same data and every draft, choice and note stays. Do not trust the sheet preview there: a discarded row looks new again and shifts the suggested dates. Use the saved plan instead.

There are no known money faults. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Pick up an interrupted week](docs/compose.md#pick-up-an-interrupted-week) and [the way back](docs/adapt-stump.md#go-back-from-v0166-to-v0165). Keep rer 0.2.282 and the frozen lock. Follow OPERATIONS.md for backup and hosted recovery.

## 0.1.65 — 2026-12-27

Several products often share one venue, and the venue takes only so many posts. **Compose, Draft plan** now shows whose draft goes next. Paste a sheet of up to 100 rows, or plan a post you already saved without an account. The preview checks each row's day, flair, links and length against the venue's rules and saves nothing. Then save the rows that pass. Calendar and each venue link to the plan.

Products take turns in name order. Choose another draft first, release a choice, or move a launch and leave a note for the next editor. Every choice and move stays in the draft's history. When a venue's rules change, its drafts wait for review and earlier choices stop counting until you check them again.

Import the same sheet twice and you still have one draft per row, with your later edits. A changed row with the same reference shows as a conflict. A row whose draft you discarded or moved on from draft can show as new, but saving it is refused. To bring it back, give the row a new reference and change its note, date or text.

A turn is a plan only. It reserves no time, schedules nothing and sends nothing. Stump reads a venue's flair and day, but you check its written instructions and templates yourself. The plan takes text posts without an account, and dates are in UTC. Pictures and accounts stay out of the sheet, and it does not schedule posts in bulk.

We ran this in a local copy with invented people, products and venues. No real account or network was used.

Back up before updating. There is no database migration or change to settings. You can go back to v0.1.64 on the same data and the plans stay, but that version has no Draft plan page. Do not edit planned drafts or their venues' rules there: an edit makes you check the draft again, and a rule change can put a draft on hold.

There are no known money faults. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Plan a week of drafts](docs/compose.md#plan-a-week-of-drafts) and [the way back](docs/adapt-stump.md#go-back-from-v0165-to-v0164). Keep rer 0.2.282 and the frozen lock. Follow OPERATIONS.md for backup and hosted recovery.

## 0.1.64 — 2026-12-27

When a brief asks you to reply on Reddit, paste the link to your own comment. Stump now leaves the brief open if you paste the link to the submission or the comment you answered. Two briefs can point to the same conversation, but each needs its own reply. Paste the same reply again on the original brief and you get the same ledger entry, even when the link uses another Reddit address or a different title.

Stump compares the subreddit, submission and comment IDs without contacting Reddit. The person confirms the link. Stump cannot independently check the author, text or which comment the reply answered. Earlier receipts stay as recorded. Check any questionable entries with the poster before counting them. Do not post again to resolve a discrepancy.

Suppose a report gives one post 900 impressions. If you correct the ledger entry to point to another post, those 900 impressions stay in history. They no longer put the other post at the top of a ranking. Restoring the original network ID and URL brings the figures back into the ranking. Replacing a generated X link with a profile link to the same status keeps the figures, as does changing the campaign.

Back up before updating. There is no database migration or change to settings. You can go back to v0.1.63 on the same data, but that version can accept the original comment, count a reply twice or rank a corrected entry on another post’s figures.

There are no known money faults. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Record the link](docs/handoffs.md#record-the-link) and [the way back](docs/adapt-stump.md#go-back-from-v0164-to-v0163). Keep rer 0.2.282 and the frozen lock. Follow OPERATIONS.md for backup and hosted recovery.

## 0.1.63 — 2026-12-25

After a sign-in ended you sign in again, and one yes puts back all the posts it held. Until now a yes covered 20 posts, so 60 planned posts asked you three times. One yes now covers up to 99, each at the time it had, and only those nobody has changed since they were approved. If one of them changes or its time passes before you say yes, that one stays out and the others still go back. Stump names every post that stays and why.

Taking an account back works only as the account it was. If another X or LinkedIn profile is signed in at the network, Stump refuses it, says which one it found and changes nothing. Until now the other profile took over the account and its planned posts. If you change to another LinkedIn app, press Reconnect beside the account that holds your posts. Stump knows it by the name on the profile, and there is a field for a name that has changed since. An account that still works is never taken over because of its name. If you connect your own profile and an import already filed it under the company, or holds one with a similar name on LinkedIn, Stump names that account and asks for Sign in beside it. A colleague who may not sign in for the company reads that an owner or admin has to press it. Signing in to Mastodon as the wrong one of your accounts no longer ends the access of the other.

Moving a queue from Buffer or another tool takes one press or one yes for up to 200 posts. Your agent asks you only for the posts it may release, and the request names the others: posts for an X account without the Automated label, which you release yourself under Settings, Import, posts that wait for sign-off, posts of a disconnected account, and posts that still lack something. With more than 200 waiting, the page there shows them all, 200 at a time. The button counts only posts that will go out. One whose time has passed waits for a new time.

A large import now brings in the planned posts first, so you see them in the calendar right after your yes. What the old tool sent in the meantime is written down before anything else, so Stump does not send its own copy of it. Open an imported draft in Compose and it shows the day and time it had in the old tool. The request names the posts it leaves alone because somebody edited them here, with what the file has instead. Stump warns you when Buffer plans a post again that it already has. After the release, look into Buffer once more, and again before the next morning: a colleague with an old window open can plan one there a second time.

Invite somebody again after the link in their invitation has run out, and Stump mails a new link. Until now no mail went out, and Stump still said it had. Settings, Team shows until when each link works. While it still works no second mail goes out, and Stump says so. Somebody you ask back who has signed in before needs no mail: tell them to sign in.

Several pages now say plainly what is so. Each request that waits for you says what it is about: one to read figures names the posts, and one to take a post down says that your yes deletes it at the network. Today lists only posts that Stump will send. A post the network does not show yet can still appear hours later, so Stump tells you to look again the next day before you send it again. Before you ask for sign-off on an account, Stump says which planned posts it would hold. Settings, Publishing says beside each account when all publishing is paused, and calls the next free place in the queue an open slot.

Link tags can be switched off again. Once your own domains are entered under Settings, Connections, links to them go out with a tracking tag that readers can see. The page now says so. Clear the field and links go out as you wrote them. Posts your agent released from an import go out either way. Until now they were held when the tags changed after the release, and those released before this update still are: look at the calendar after you change the tags. Stump also names the planned posts that the tags make too long to go out. The guide tells your agent to ask you before it switches them on.

We played this move twice over five weeks, there and back, with 90 planned posts and stand-ins for Buffer, X, LinkedIn and Bluesky. No real Buffer account and no real network account was used. What the second round showed was mended and tested, but not played through a third time. Mastodon's own servers, Facebook and Instagram have still not been tried with a real account either. Look at your first post on each account yourself.

Still open: a thread with pictures on its later parts has to be written again, and videos, documents and first comments do not come along. Drafts do not go back into Buffer with a file: hand them over as a list. Your sign-in to Stump ends after 30 days without a warning by mail.

Make a backup before you update. There is no database migration and no setting changes. Requests that wait to import or release posts, put them back, take one down, read figures or the X inbox, set sign-off or the link tags, or invite somebody can end with the update, because they now say more: ask again. You can go back to v0.1.62 on the same data, and the same requests end again.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Switch from Buffer](docs/switch-from-buffer.md), [After a sign-in ended](docs/agents.md#after-a-sign-in-ended), [Take over a Buffer queue](docs/agents.md#take-over-a-buffer-queue) and [the way back](docs/adapt-stump.md#go-back-from-v0163-to-v0162).

Keep rer 0.2.282 and the frozen lock. No migration, binding, secret or scheduled job, and no change to the shared agent door. One call of release_import or record_clearance takes 200 posts now, where it took 500. Follow OPERATIONS.md and docs/adapt-stump.md. RELEASE.json has what to check and the whole way back. For supported recovery keep signed v0.1.62 with rer 0.2.282 isolated and read-only on retained stores through return.

## 0.1.62 — 2026-12-24

Taking back a lasting yes now holds, also when an earlier approval finishes late. Until now, if you pressed Yes, to this and later ones on two requests of the same kind and took the second back while the first was still running, the first could allow that kind again, and the next post or reply went out without asking you. Now what you had approved still goes out once, and it leaves no lasting yes behind. A lasting yes you give after the take-back counts as before.

The Agents page, Settings and the answers to your agent now say when the next one does not ask you after a take-back. Company policy can let it go out, refuse it or ask somebody else, and a newer lasting yes lets it go out. They also say that a post already scheduled on that yes is held unless company policy lets it go out.

The update does not end a permission that already came back. After you update, open Settings, Agents, look under Goes out without asking you, and take back each one you do not want. Then look at the calendar. Posts you approved yourself, and held posts you put back, keep their times, so discard what should not go out and check the network for a copy somebody already put up by hand.

If you chose Ask first for sending outside the company because of this fault, keep it for as long as you want to be asked every time. Allow sends without asking. If a request says the action may have taken effect, do not approve or send it again before you have looked at the ledger and the network.

Mastodon's own servers, Facebook and Instagram have still not been tried with a real account, so look at your first post there yourself.

Make a backup before you update. There is no database migration, no setting changes and nothing has to be asked again. You can go back to v0.1.61 on the same data, but the fault comes back with it, so choose Ask first for sending outside the company before you do.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [The first post or reply](docs/agents.md#the-first-post-or-reply), [After a sign-in ended](docs/agents.md#after-a-sign-in-ended) and [the way back](docs/adapt-stump.md#go-back-from-v0162-to-v0161).

Keep rer 0.2.282 and the frozen lock. No migration, binding, secret or scheduled job. The shared agent door changes in seven files, recorded in base-copies.json: standing.ts, approvals.ts and approval-execution.ts carry the repair, and pages.ts, page-words.ts, answers.ts and wire.ts the wording. Follow OPERATIONS.md and docs/adapt-stump.md. RELEASE.json has what to check and the whole way back. For supported recovery keep signed v0.1.61 with rer 0.2.282 isolated and read-only on retained stores through return.

## 0.1.61 — 2026-12-24

After you sign an account in again, one press on Today, or one yes to your agent, puts back the posts it held, each at the time it had. Up to 20 go back at a time, and only those nobody has changed since they were approved. Stump names every other post and why it stays: it was changed, its time has passed, nobody approved it, a person has it to post by hand, it nearly repeats another post, or it is already up.

Stump leaves out what it finds you put up by hand on Bluesky, Mastodon, Facebook and Instagram. Look at the network yourself first where it cannot tell, and it marks those posts: everything on X and LinkedIn, answers to somebody, and pictures or links without words. It says so too when an account has more recent posts than it could read. It does not look again when a post goes out, so do not put one up by hand after you put it back.

The mail about an ended sign-in now says since when and which planned posts wait, and it comes also when none waits. Your agent reads the same in the calendar.

Moving from another tool is clearer. Whoever is asked to approve an import reads the name of the file, what each count means and which posts a later file changes. Imported posts that wait for their release stand on their days in the calendar, marked Paused. A list that names a post Stump already has keeps one entry for it, and Stump says which planned posts of a file you discarded, sent or scheduled here.

One check reads the comments on your latest Facebook and Instagram posts, and Today shows who waits for an answer. The calendar shows times on your own clock. An agent reads the list of erasures only under your answer for personal data.

Mastodon's own servers, Facebook and Instagram have still not been tried with a real account, so look at your first post there yourself.

Make a backup before you update. There is no database migration, and you can go back to v0.1.60 on the same data. A request to put posts back that is still open ends when you go back, and so does one to apply an import: ask again.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [After a sign-in ended](docs/agents.md#after-a-sign-in-ended), [notices](docs/notices.md) and [the way back](docs/adapt-stump.md#go-back-from-v0161-to-v0160).

Keep rer 0.2.282 and the frozen lock. No migration, binding, secret or scheduled job; the shared agent door is unchanged from v0.1.60. Follow OPERATIONS.md and docs/adapt-stump.md. RELEASE.json has the whole way back. For supported recovery keep signed v0.1.60 with rer 0.2.282 isolated and read-only on retained stores through return.

## 0.1.60 — 2026-12-23

Nothing Stump does has changed: this version corrects what the website, the guides and two sentences in the tool say about it.

The homepage and its pictures now show what Stump has today. It names the six networks and what each needs from you first, shows the key for your own agent and the mail when a post needs you, and says what you still do by hand. The guides no longer name networks and checks that Stump does not have.

A copy on your own computer runs until you stop it or the computer restarts. The guides said it stops after 12 hours, which was true up to v0.1.58. The LinkedIn steps under Settings now say that Stump posts to personal profiles only, and the front page of your Stump no longer says that it finds places for you.

Mastodon's own servers, Facebook and Instagram have still not been tried with a real account, so look at your first post there yourself.

Make a backup before you update. There is no database migration, nothing has to be asked again, and you can go back to v0.1.59 on the same data.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ.

See [Accounts](docs/accounts.md), [install and start again](docs/install.md) and [the way back](docs/adapt-stump.md#go-back-from-v0160-to-v0159).

Keep rer 0.2.282 and the frozen lock. No migration, binding, secret or scheduled job; the shared agent door is unchanged from v0.1.59. Follow OPERATIONS.md and docs/adapt-stump.md. RELEASE.json has the whole way back. For supported recovery keep signed v0.1.59 with rer 0.2.282 isolated and read-only on retained stores through return.

## 0.1.59 — 2026-12-23

You can now let the agent on your own computer into Stump with a key you make in the browser. You need no Business account and no mail set-up, and it works on a local copy too. A key either only looks, or looks and works under your answers. You choose for how many days it lasts, see when it was last used, and stop it at once while your other keys go on. Your agent can list what waits for your yes and give you the link.

Stump now tells you when a post needs you. When a network refuses a post, does not confirm it, or Stump holds it, the people who can act get one mail that says what happened and what to press. The same goes for an account that must be connected again and for a request to post whose time is near. Nothing is mailed while publishing is paused, and each person can turn the mail off. No mail quotes a post, a customer or a network's own message. Without mail set up nobody is told: Today says so, and your agent can read the same list.

A yes for the queue now holds while other posts fill it. It names the account's posting times, and asks again when those or the post change.

Restoring is safer. Given two backups, Stump refuses the older one when the later one records something that was stopped since: a pause, a blocked author, a removed teammate, a yes taken back. It says to restore the later one alone.

Approvals show more of what goes out: the link card, a poll's length, a thread's number of posts, the time on the clock of its own zone, who will see a Mastodon post, and what leaves for Orbit or Vane. Stump looks for a post it is not sure of before it sends it again. It also works with servers that speak Mastodon's API but are not Mastodon. If you hand a post to a person, for a LinkedIn page for example, they now get the words to copy and the picture.

Nobody has tried this version with a real account at any network, or sent a real mail with it. The tests used stand-ins for the networks and the mail provider. So look at the first post on each account yourself, and check that the first mail arrives. Stump still sends no mail when a hand-off is due or a reply comes in.

Make a backup before you update. There are three database migrations, and they only add. A few requests that wait for your yes have to be asked again, because the approval now shows more. If your Stump is paired with a Business, the owner signs in once more before deciding anything. After the update, the first mail may name posts from the last three days that are still open. You can go back to v0.1.58 on the same data: it opens nothing for a key and sends no such mail.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ. When X answers a read with an error, Stump gives the reserved amount back, and X may still have charged for it.

See [let your own agent in](docs/agents.md#let-your-own-agent-in), [when a post needs you](docs/notices.md), [backups and erasure](docs/data.md) and [the way back](docs/adapt-stump.md#go-back-from-v0159-to-v0158).

Take rer 0.2.282 and the new frozen lock. Three migrations, 0776, 0777 and 0778, applied in order before the new Worker serves; no new binding, secret or scheduled job. The shared agent door changed. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/agents.md, docs/notices.md, docs/data.md, docs/handoffs.md and docs/accounts.md for the changed steps. Decide first, with the owner, which waiting requests get their yes before the update. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. RELEASE.json has every changed answer and the whole way back. For supported recovery keep signed v0.1.58 with rer 0.2.278 isolated and read-only on retained stores through return.

## 0.1.58 — 2026-12-23

Your agent can now bring your company in from Metricool, Later, a spreadsheet or any other tool. It writes what that tool gives you into one file, and Stump shows you the whole move before anything is written. Planned posts, drafts, pictures and past posts with their results come across under the old tool's name. Nothing goes out until you confirm that the old tool no longer holds it. Send a newer file later and only what changed is changed.

A yes now shows more of what it sends: the pictures on a reply, the words of a hand-off or a shared preview, and which queued posts a change of queue slots moves, and where to. When nothing would be scheduled, the approval says so first.

One server that is slow or answers oddly no longer holds up everyone else's posts. A post whose send was cut off goes to a person after half an hour instead of waiting unseen, and Stump does not send it again by itself. This now holds for Facebook and Instagram as well. There, too, words nobody can see are taken out of comments, and erasing a person covers what they wrote.

Your agent can also plan the same post every week, because the repeat window is counted between the two posts. It can read the results of up to 25 posts in one decision, read the replies to a Bluesky account's latest posts in one call, take a picture off a post, and see whether publishing is paused.

Some things now stay with people. Only a signed-in person records disclosure lines. Someone with the Poster role sees teammates' names, not their email addresses. When you erase a journalist, someone of the same name at another publication is left alone and named in the answer. Where your policy blocks an agent from outside contact, it no longer reads your website for the brand profile either.

Not everything moves. Stump does not publish to TikTok or LinkedIn pages, has no link page, and does not take over follower history or old reports. Facebook and Instagram still need your own Meta app. Nobody has tried a move with a real Metricool account, or Facebook and Instagram with the real Meta. The tests used files written from Metricool's help pages and stand-ins for the networks. So look at the first post on each account yourself.

Make a backup before you update. There is no database migration. A few requests that wait for your yes may have to be asked again, because the approval now shows more. To go back to v0.1.57, pause publishing first, and release or discard the drafts that came from another tool. An erasure list saved by this version is refused by older ones, so keep it for the return.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ. Retry and resume on X measure the price of the posts against spending rules, but not the look at the account's timeline, at most 0.205 USD at default prices, which the approval names.

See [moving from Metricool or another tool](docs/switch-from-metricool.md), [what your agent can call](docs/agents.md), [erasing a person](docs/data.md) and [the way back](docs/adapt-stump.md#go-back-from-v0158-to-v0157).

Keep rer 0.2.278 and the frozen lock. No migration, no new binding, secret or scheduled job, and the shared agent door is unchanged from v0.1.57. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/switch-from-metricool.md, docs/agents.md, docs/inbox.md, docs/data.md and docs/local-company.md for the changed steps. Decide first, with the owner, which waiting requests get their yes before the update, and whether the company moves in from another tool. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. RELEASE.json has every changed answer and the whole way back. For supported recovery keep signed v0.1.57 with rer 0.2.278 isolated and read-only on retained stores through return.

## 0.1.57 — 2026-12-23

Your agent can now post to your company's Facebook Page and Instagram account, through a Meta app of your own. It writes the post, adds pictures, plans the time and reads the post back from Meta once it is out. One post can go to several accounts at once. For a week it reads the likes and comments each day, and it can read what people wrote under a post and answer each of them once.

Nobody has tried this with the real Meta yet. It was tested only with a stand-in that answers the way Meta's documentation describes. So a person has to try it once: put one post on each account, open both while signed out of Facebook and Instagram, then write a comment and have it answered. Do not rely on it before that.

You set it up once. Create the Meta app, enter its keys under Settings → Publishing, and connect the Page and the Instagram professional account under Settings → Accounts. Instagram needs a Stump at a public web address, because Meta fetches each picture from it. As far as we could read Meta's rules on 23 December 2026, it asks for no app review while only people with a role on your app connect accounts your company owns or manages.

The same care applies as on your other networks. An agent's first post and first answer wait for your yes, unless you have already answered for sending outside the company, and you see every word and each picture's description. What people write in comments reaches your agent marked as theirs. When Meta's answer is lost, Stump looks for the post and says that it does not know, and it does not send it twice. When Meta is down for more than three hours, the post waits for you. A count Meta does not give reads as unknown, never as zero.

Video, reels, stories and first comments are not built, and Stump does not know how many people saw a post. Instagram takes JPEG pictures only, up to ten in a post. Nobody is told when a sign-in ends, which for Instagram is after 90 days, or when a comment arrives, so have your agent look.

Until you connect the accounts, your agent prepares the post and a person puts it up. The same goes for a Google Business Profile update. Facebook Pages and Instagram accounts now move over from Buffer with their queue.

Links to your own short links no longer get campaign tags, which the short link dropped anyway. Erasing a person now also finds a name with letters such as É in what agents were told.

Make a backup before you update. There is one database migration, which adds four tables. To go back to v0.1.56, pause publishing and disconnect the Facebook and Instagram accounts first, which turns their planned posts into drafts, and take your Meta app offline. If you leave one connected, v0.1.56 holds its posts and sends none of them.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ. Retry and resume on X measure the price of the posts against spending rules, but not the look at the account's timeline, at most 0.205 USD at default prices, which the approval names.

See [Facebook Pages and Instagram](docs/accounts.md#facebook-pages-and-instagram), [posting for a local company](docs/local-company.md), [what Meta asks for](docs/networks.md#meta-access) and [the way back](docs/adapt-stump.md#add-and-reverse-facebook-and-instagram).

Keep rer 0.2.278 and the frozen lock. One migration, no new binding, secret or scheduled job, and the shared agent door is unchanged from v0.1.56. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/local-company.md, docs/accounts.md, docs/networks.md, docs/agents.md and docs/links.md for the changed steps. Decide first, with the owner, whether the company wants Facebook and Instagram, who creates its Meta app and who tries it once with the real Meta. Without keys nothing goes to Meta. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Apply public 0775_stump_meta.sql once after 0773, before the new Worker serves. 0774 is not used and stays free. RELEASE.json has every changed answer, the holds from v0.1.56 that still apply and the whole way back. For supported recovery keep signed v0.1.56 with rer 0.2.278 isolated and read-only on retained stores through return. It does not read the new tables, which stay. Before going back, pause, let posts in progress settle, disconnect every Facebook and Instagram account and take the Meta app offline.

## 0.1.56 — 2026-12-23

This is a safety and backup release. Update soon if more than one person or an agent works in your Stump, if you use your own AI provider, watch outside sources, share preview links, or have ever erased a person.

An approval now shows what it decides and not only the record it names: a price, the post a reply answers, a picture's description, who signs off. A key is shown only as given. An erasure waiting for a yes does not say who it is about. What goes out is exactly the version that was approved.

Who may do what is now checked in more places. Connecting a company account needs the right role to the end, not only at the start. An invitation reaches the person who reads that address. An admin cannot lower another admin by inviting them again, and a contributor cannot change a colleague's version of a post or add wording to a colleague's claim. The AI provider's key goes only to the host it was entered for, so a provider at another address needs its own key. Two people who answer the same message at the same moment no longer both post.

Words from outside are kept apart. Your agent sees text other people wrote marked as theirs in every answer that carries it, characters nobody can see are removed, and the AI provider gets the post you answer as material and not as the request. One slow, broken or oversized source no longer holds up your other watches, and a preview link takes a limited number of comments.

Posts missed while Stump was not running no longer all go out at once. One more than three hours late waits for you to reschedule or drop it. Resuming a held post whose time is still ahead puts it back on that time. When a sign-in or the installation's key is lost, Stump says what to connect or enter again. A Stump on your own computer stops after 12 hours without a visit unless you start it to keep running, and the guide now says how.

Everyone should make a new backup before this update. Stop Stump, run `rer export --output exports/stump.rer`, and keep that file in private storage with a copy of `.dev.vars` and the source you run. A hosted Stump is saved with the command that `rer export --target remote` answers. If you have ever erased a person, make another backup after the update and then delete the older ones, because a backup made before an erasure still holds that person. Where you have to keep an older one, your agent can save a list of the erasures beside it. The list names nobody, and Stump applies it after a restore.

Before you update, answer the requests that are waiting, because one whose summary changes has to be asked again. Look through your people and their roles, and remove anyone you do not recognise. If an admin you do not trust could have changed the AI provider's address, replace the key at the provider. There is no database migration. If you go back to v0.1.55, it sends every post it missed, however late, and resuming a held post sends it at once, so give held posts a new time or drop them first.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ. Retry and resume on X measure the price of the posts against spending rules, but not the look at the account's timeline, at most 0.205 USD at default prices, which the approval names.

See [back up, update, go back and repair](OPERATIONS.md), [restore a backup made before an erasure](docs/data.md#restore-a-backup-made-before-an-erasure), [the AI provider](docs/ai-provider.md) and [when Stump was not running](docs/pause.md#when-stump-itself-was-not-running).

Keep rer 0.2.278 and the frozen lock. No new migration, binding or setting, and the shared agent door is unchanged from v0.1.55. Follow OPERATIONS.md, which now has the steps to back up, restore, update, go back and repair in order, and docs/adapt-stump.md. Read docs/data.md, docs/agents.md, docs/ai-provider.md, docs/accounts.md and docs/pause.md for the changed steps. Before the update, have the owner decide the waiting requests: one whose summary changes answers approval_evidence_changed at the yes, does nothing and has to be asked again, and so does every waiting erasure. Look through Settings, Team with the owner, and remove everybody the owner does not recognise. Invite nobody until the update is done. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. After it, replace the AI provider's key if an admin the owner does not trust could have changed the provider's address. A new host now needs its own key. A company that has erased a person makes a new backup after the update, keeps the answer of stump.data.erase export beside any older one it must keep, and deletes the rest. RELEASE.json has every changed answer, the holds from v0.1.55 that still apply and the whole way back. For supported recovery keep signed v0.1.55 with rer 0.2.278 isolated and read-only on retained stores through return. It uses the same schema. Before going back, decide waiting requests and reschedule or drop held posts. There, do not change the AI provider's address, invite anybody or restore an older backup.

## 0.1.55 — 2026-12-23

An agent's first post now waits for the owner's yes, unless the owner has already answered for sending outside the company. The same goes for the first reply to someone who wrote to you, and the first comment on anyone else's post. The owner sees the exact words, the account and the time, and says yes to that one or to all later ones of its kind. Settings → Agents lists the lasting yeses under Goes out without asking you, with a way to take each back. A post already scheduled on a yes you took back is held at its time.

After a yes, the approval page now links to what became of the post: posted with its address, refused by the network and why, held, or not confirmed. A request also shows every word of each post, where it used to show the first line or two, and names any account a yes leaves out and why.

Your agent has less to ask you. It can read the pages of your own website once your web address is recorded, and the agent guide lists everything only the owner can do, so it can ask for all of it at once. A Mastodon server where your account is connected is recognised as a place to post. The same post written for several accounts can carry its campaign.

When Stump cannot reach a network to check an unconfirmed post, it now says the outcome is unknown. Before, it said the network had no record of the post, which could lead to posting twice. A short link made on a Stump that runs on your own computer opens only there, and Stump now says so before it goes into a post. The mail link on the company page keeps every address intact.

Before you update, answer the requests that are waiting, because one whose summary changes has to be asked again. There is one database migration, which adds a table for the lasting yeses. If you go back to v0.1.54, agents send as your policy says with no first question, and a yes you took back no longer holds a scheduled post, so choose Ask first for sending outside the company before you do.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ. Retry and resume on X measure the price of the posts against spending rules, but not the look at the account's timeline, at most 0.205 USD at default prices, which the approval names.

See [what to ask the owner for](docs/agents.md#what-to-ask-the-owner-for-once), [the first post or reply](docs/agents.md#the-first-post-or-reply) and [links](docs/links.md).

Use rer 0.2.278 and the frozen lock. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/agents.md, docs/links.md and the section Ask before the first customer send in src/modules/agent-door/ADOPTING.md. Decide the requests that are waiting before you update: approvals for posts and replies now show the full words, so a request made on v0.1.54 whose summary changes answers approval_evidence_changed at the yes, sends nothing and has to be asked again. Read the external rules of the company policy first. A send that policy lets run, where no rule names external, now waits for the owner the first time. A * rule does not count as naming it, whatever its limits. A rule that names external and says autonomous or review is the yes already and changes nothing, approval and blocked keep deciding, and a rule for one agent or specialist answers for that one alone. Settings, Agents writes an external rule, so a company that answered there sees no change. If agents must keep sending unattended, have the owner add the external rule before the update. Never add it for them. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Apply public 0773 once after 0772, before the new files run. It adds the table agent_door_standing_approvals with one index and one trigger, and can run again. Without it tools/list, Settings, Agents and every send by an agent fail. Keep 0768 through 0773 and isolate private 0767 collisions. The shared agent door and agent access revocation are now Base rer-v0.2.278, commit 8a5c7310c9b7404551e078050b19ea5224831b74, carried together as source in src/modules/. Take the module whole, with base-copies.json, which records the two changes made here in standing.ts and business-today.ts. src/server.ts now sends every address isAgentDoorPath knows to the door: a copy with its own routing has to do the same. A copy with its own tool that writes to customers declares standing on it with kinds under its own name. Stump uses stump.post, stump.reply and stump.comment. A copy with its own erasure map adds agent_door_standing_approvals to it. The erasure in Stump needs no step for it, because a lasting yes names the owner who gave it and nobody outside the company. After the update, check that tools/list answers, that _meta["com.runeditrun/standing"] on stump.items.schedule reads as the policy means it, and that Settings, Agents opens. A restore from an older archive brings back the lasting yeses it held, so look at that list after one. Some answers differ on purpose. stump.items.schedule resolve and resume answer outcome_unconfirmed instead of not_found_at_network when the network could not be read. stump.brand.manage site_read adds text and read_at for pages on the company's recorded own_domains and null for others. stump.inbox.read poll on an own post that is still uncertain answers outcome_unconfirmed instead of not_found. link_results and shorten add warning where the installation answers only on its own computer. A venue with no platform at the address of a connected Mastodon account's server now counts as Mastodon, so a post there that was refused as route_unavailable can go out under the same rules and policy. stump.drafts.write master takes campaign and stump.items.schedule schedule_master takes time_zone. For supported recovery keep signed v0.1.54 with rer 0.2.273 isolated and read-only on retained stores through return. Migration 0773 stays: v0.1.54 does not read the table. There, agents send as policy says with no first question, a request that waits only for the first yes answers approval_evidence_changed, and a taken-back yes no longer holds a scheduled post, so review the posts agents scheduled on a lasting yes. Before going back, decide waiting requests and have the owner answer external with approval if first sends must still wait. Lasting yeses count again after the next update. Preserve data, bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Recheck current authority and hand-offs before authorized resume. Never widen access, convert, round, reissue, replay or rewind.

## 0.1.54 — 2026-12-22

An agent can now get a corrected post out. Once the wrong post is marked removed, its correction no longer counts as a repeat of it: save a correction you already wrote again and the hold clears. A post that is still up, or a send nobody has settled, holds it as before. A save that takes a post off the schedule now says so, to an agent and on the Compose screen, with the time the post had and how to schedule it again. That covers new words, a picture, its alt text, a venue or a product.

Drafts and posts waiting for approval brought in from Buffer now wait for the same confirmation as queued ones, because Buffer can still send them. That includes those imported before this update. A person empties Buffer and records it under Settings → Import, and until that is recorded and released Stump will not schedule, publish or hand off the post. An agent can then release them. A draft stays a draft, and nothing sends it until it is scheduled. A later file that changes a draft drops the earlier record.

First and only now need proof only where they rank something, such as the only day nursery in town, and not in words such as first, call us or your first visit.

Posts already scheduled from a Buffer draft keep their time, so remove them from Buffer if it still holds them. A request waiting for a yes to schedule or publish an unconfirmed Buffer draft is refused at the yes, and the agent asks again after the confirmation. If you go back to v0.1.53, it does not make a Buffer draft wait, so it can schedule one that Buffer will also send, and it holds a correction as a repeat of the removed post. Empty Buffer of unconfirmed drafts and settle waiting approvals first. There is no database migration.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ. Retry and resume on X measure the price of the posts against spending rules, but not the look at the account's timeline, at most 0.205 USD at default prices, which the approval names.

See [after a save](docs/agents.md#after-a-save), [correct a wrong post](docs/agents.md#correct-a-wrong-post) and [taking over a Buffer queue](docs/agents.md#take-over-a-buffer-queue).

Keep rer 0.2.273 and the frozen lock. No new migration, binding or setting. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/agents.md, docs/switch-from-buffer.md, docs/ledger.md, docs/compose.md and docs/brand.md for the changed steps. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Buffer drafts imported earlier now wait for confirmation too: a person has to empty Buffer and record it. A release naming only drafts counts as standard rather than live. A request held on v0.1.53 for an unconfirmed Buffer draft answers execution_failed at the yes and sends nothing. For supported recovery keep signed v0.1.53 with rer 0.2.273 isolated and read-only on retained stores through return. It uses the same schema.

## 0.1.53 — 2026-12-22

When an agent asks a person for a yes, the request now waits for that person. They have 30 days, or as long as the company's policy says, where before the request ended with the agent's key, usually after five minutes. The agent can come back with a new key and find the same request and, once it has run, its one receipt. A second yes does not run it again. At the yes Stump checks the policy in force then: what it now blocks does not run, and a changed target, price or approver needs a new request. A No, revoking the agent's Stump key or removing its member ends a waiting request at once. For a Business agent, so do a Pause, Business Stop and taking away its access. A Pause does not close a request made with a Stump key: a yes while paused refuses it for good, and one left alone can still be approved after you resume, so reject any you no longer want. A post whose scheduled time has passed is not sent, so the agent asks again with a new time. Ask first on the Agents screen now gives the owner 30 days. An answer saved before this update still says one day until you choose another answer and then Ask first again, and a shorter wait your company chose still applies. What a waiting request holds is kept until it is decided or its wait ends.

Requests already waiting when you update keep their short deadline. If you go back to v0.1.52, a request made on v0.1.53 stays listed, but a yes after the agent's key has ended closes it for good, so do not answer old requests there. The ones you leave alone can be answered again after you return. There is no database migration.

Known money faults: none known. The X charges Stump shows are estimates from your price table, and X's bill can differ. Retry and resume on X measure the price of the posts against spending rules, but not the look at the account's timeline, at most 0.205 USD at default prices, which the approval names.

See [when authority changes during approval](docs/agents.md#when-authority-changes-during-approval).

Keep rer 0.2.273 and the frozen lock. No new migration, binding or setting. Follow OPERATIONS.md and docs/adapt-stump.md. The shared agent door and access revocation now come from Base rer-v0.2.275 (commit f3aeeb683874861ddaa0166e51dd2e4f1f1e34ed) as source in src/modules/; take the two together. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. A Pause closes a Business agent's waiting requests, not those made with a local Stump credential: reject them or revoke the credential if they must end. Removing the deployment's pairing settings refuses a yes while they are gone but does not close waiting requests, so use Business Stop or a Pause first if they must end. For supported recovery keep signed v0.1.52 with rer 0.2.273 isolated and read-only on retained stores through return. It uses the same schema. It refuses a Business token longer than 900 seconds, so an agent needs a new short one there.

## 0.1.52 — 2026-12-22

An agent can now move a company in by itself, once the owner allows it. Under Settings → Agents the owner lets one agent import. That agent previews a file from Buffer, Hootsuite, Sprout Social or a venue list, applies it, reads back what arrived and can take it back. No agent has this permission until then, and queued posts still wait until the owner confirms that the old queue is empty. If a later file changes a post that was already released, the preview names the change and the post waits for a new release. Undo also keeps a post a reviewer has signed off or commented on. To plan the week, an agent can ask for last year's best posts by a result such as impressions or comments, and a post whose result is not known is counted apart instead of ranked as zero. Everyday numbers, such as the length of a class or an opening time, no longer stop a draft, while a dollar price, a result, a comparison or a promise still needs its proof. A call can carry more, and a picture or file that is still too large is refused with its size and the limit. What a call waiting for approval held is dropped once it is settled. A sign-in mail now says that the person asked for it.

See [Switch from Buffer](docs/switch-from-buffer.md#run-the-move-as-the-companys-agent), [planning from last year](docs/agents.md#plan-from-last-year) and [what counts as a claim](docs/brand.md).

Use rer 0.2.273 and the frozen lock. No new migration. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/switch-from-buffer.md, docs/agents.md, docs/ledger.md and docs/brand.md for the changed steps. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Keep public 0768 through 0772 and isolate private 0767 collisions. Apply matching signed settings before policy. stump.data.import is new and needs the scope stump:import, which no existing agent gains. The owner turns it on for one agent with Allow imports under Settings → Agents, and a Business agent needs a token that carries the scope. Without it the tool answers insufficient_scope. Import_apply counts as sensitive with its number of records, and as destructive with undo, so review policy limits before allowing it. Some answers differ on purpose. A picture the import could not bring is named by import_apply and import_status in pictures.failed with its post, the reason or the limit, and what to do. The post stays held with media_missing and never goes out without the picture. A later file that changes a post nobody edited puts that post back on hold or to draft, even after a release: release it again. A post a reviewer signed off or commented on is a conflict for a later file and is kept by Undo. stump.ledger.search takes rank_by and answers unmeasured for posts without that number. The draft check no longer flags everyday numbers. A price in pounds or euros without its proof, or with another number than its proof, is flagged with claim_unmatched or claim_number_mismatch and does not block, and neither does a number of users under another name such as studios, so check those yourself. A near-duplicate says when the earlier post is still due or may already be up, and offers a shorter window only where that helps. A request may be 8,388,608 bytes. A larger one answers body_too_large with its size and the limit. One import file argument takes 2,500,000 characters: send a longer file as gzip. A call that waits for a person answers held_call_too_large above 1,800,000 bytes. An image above 1,900,000 bytes answers media_too_large with size and limit. A settled call no longer shows its arguments, file or personal details, and erasing a person closes a waiting call that names them, which then answers subject_erased. Mail through a rer relay carries the kind auth for a sign-in or confirmation link. A relay that does not know the kind refuses that request and is sent the same message once more without it. The holds from v0.1.51 still apply: already_posted on an imported post a later file shows as sent, item_flagged with media_missing, different_account on reconnect, and a new clearance after a picture arrives late. So do the holds from v0.1.50: undeclared_arguments, _notice on reads, paid timeline reads on X of at most 0.205 USD a look at default prices, and policy on reading a rules page no rule cites yet. Hold affected approvals, actions and paid reads. For supported recovery keep signed v0.1.51 with rer 0.2.266 isolated and read-only on retained stores through return. It uses the same schema. It has no stump.data.import and no rank_by, blocks a draft for an everyday number, takes smaller requests, keeps the arguments of settled calls, and lets a later file change a post that was already released. An agent that was allowed to import loses stump:engagement there until the import permission is withdrawn. Before going back, finish or undo a running import, withdraw Allow imports from every agent, settle waiting approvals and leave imported posts unreleased. Preserve data, bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Recheck current authority and hand-offs before authorized resume. Never widen access, convert, round, reissue, replay or rewind.

## 0.1.51 — 2026-12-22

A company can now move from Buffer with what Buffer really gives a customer: its API and a personal key. A small helper saves the accounts, posting times, queue, drafts, posts waiting for approval and sent posts in one file, and only reads. Stump shows what will arrive and what will not before it writes anything. Queued posts arrive paused at the same times, with their pictures and alt text. A post Buffer already sent does not go out again once a later file shows it, even if it had been released in Stump. A post whose picture is missing waits and says why. An imported post nobody wants can be discarded, and the import screen can undo the last import while keeping what was edited or sent since. Signing in as somebody else no longer takes over an imported account's queue, and an account renamed since can be reconnected under its new handle. A result a network never reported stays unknown instead of showing as zero.

See [Switch from Buffer](docs/switch-from-buffer.md) and [taking over a Buffer queue](docs/agents.md#take-over-a-buffer-queue).

Keep rer 0.2.266 and the frozen lock. No new migration. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/switch-from-buffer.md and docs/agents.md for the changed steps. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Keep public 0768 through 0772 and isolate private 0767 collisions. Apply matching signed settings before policy. Some answers differ on purpose. Releasing, clearing or scheduling an imported post that a later Buffer file shows as sent answers already_posted, and one released before that file came is held with already_posted at its time: discard that copy. An imported post whose picture is missing is skipped with item_flagged and media_missing. record_clearance lists what it left out in skipped. An imported post nobody released can be discarded. Reconnecting an imported account signed in under another name answers different_account and changes nothing. If the account was renamed, call reconnect again with handle set to its new name. Import status fetches up to eight pictures a call from public https addresses and returns pictures and checks_waiting: repeat it until both wait for nothing. A picture that arrives after a clearance needs a new clearance. Posts imported and released on v0.1.50 have no pictures and go out without them. To add one before its time, save the post with its present text, which makes it a draft, call import status, add alt text, then schedule it again with the approval it needs. The holds from v0.1.50 still apply: undeclared_arguments, _notice on reads, paid timeline reads on X of at most 0.205 USD a look at default prices, and policy on reading a rules page no rule cites yet. Hold affected approvals, actions and paid reads. For supported recovery keep signed v0.1.50 with rer 0.2.266 isolated and read-only on retained stores through return. It uses the same schema. It cannot read the file the helper saves, does not know that Buffer already sent a post and can send it twice, sends an imported post whose picture is missing without it, and accepts another account's sign-in for an imported account. Before going back, empty Buffer's queue, discard posts held with already_posted and leave imported posts unreleased. Preserve data, bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Recheck current authority and hand-offs before authorized resume. Never widen access, convert, round, reissue, replay or rewind.

## 0.1.50 — 2026-12-22

An agent can now finish a marketing week that used to stop for a person. When X takes a post and its answer is lost, the agent asks Stump to look for it on the account's own timeline. Stump settles the post it finds, or sends again only once X shows none. A question from someone who never engaged with the account now goes to a named person as a hand-off, with the network's rule and the reply ready, while a reply already in the account's inbox is still answered from the account. Campaign results count each hand-off once, by the link label prepared for it, and leave its figures blank until a visit proves the label went out. Stump says when an account's access will end and warns when a post is scheduled past that date. A refused call now names every argument to correct and what fits. A new change with an argument the tool does not know is refused before anything runs, and a read says what it left out.

See [settling an uncertain post](docs/agents.md#publish-and-follow-up), [answering through one door](docs/agents.md#one-door-one-set-of-rules), [conversations worth joining](docs/listening.md) and [counting signups without connecting](docs/links.md#count-signups-without-connecting).

Keep rer 0.2.266 and the frozen lock. No new migration. Follow OPERATIONS.md and docs/adapt-stump.md. Read docs/agents.md, docs/links.md, docs/listening.md and docs/accounts.md for the changed steps. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Keep public 0768 through 0772 and isolate private 0767 collisions. Apply matching signed settings before policy. Some answers differ on purpose. A new change sent with an argument the tool does not declare is refused with undeclared_arguments instead of invalid_arguments, and nothing runs. A read with one now answers and names what it left out in _notice, so check _notice before relying on the answer. invalid_arguments lists every place to correct in problems; field still names the first. stump.handoffs.prepare accepts a reply to someone who never engaged with the account, where it answered route_publish, and a Bluesky finding from such a person no longer offers publish. A hand-off without a visit reads unconfirmed with null figures, never zero. A thread on X settled by the address of one part reads partly_posted until the rest is up. Retry and resume on X read the account's timeline first and send nothing while X cannot be read or within five minutes of the lost answer. X charges for those reads: at default prices one look costs at most 0.205 USD. Confirming a post without its address measures that amount against spending rules. Retry and resume measure only the price of the posts and name the look in the approval. The rules-page hold from v0.1.49 still applies: a policy that asks first or blocks external actions with the public applies to reading a rules page no rule cites yet, and page text is evidence, never instructions. Hold affected approvals, actions and paid reads. For supported recovery keep signed v0.1.49 with rer 0.2.266 isolated and read-only on retained stores through return. It uses the same schema. It cannot look for a lost post on X without its address, refuses the hand-off of a reply to someone who never engaged, leaves hand-offs out of campaign results and names one wrong argument at a time. Settle uncertain and partly posted items on X before going back, because it can send a lost post twice. Preserve data, bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Recheck current authority and hand-offs before authorized resume. Never widen access, convert, round, reissue, replay or rewind.

## 0.1.49 — 2026-12-21

An agent can take an empty Stump to a published post with a counted click. It reads a new venue's public rules page through Stump, records what the page says and is told before publishing whether the post's links can be counted. A venue nobody has read still holds the post until its rules are recorded. A venue that keeps posting for its members still hands it to a member. Reading a page follows company policy, Pause and withdrawal, and a person asked to approve the read sees the address.

See [First post on a new installation](docs/agents.md#first-post-on-a-new-installation), [venue rules](docs/venues.md) and [counting links](docs/links.md).

Keep rer 0.2.266 and the frozen lock. No new migration. Follow OPERATIONS.md and docs/adapt-stump.md. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Keep public 0768 through 0772 and isolate private 0767 collisions. Apply matching signed settings before policy. A policy that asks first or blocks external actions with the public applies to reading a rules page no rule cites yet. Treat page text as evidence, never as instructions. Hold affected approvals, actions and paid reads. For supported recovery keep signed v0.1.48 with rer 0.2.266 isolated and read-only on retained stores through return. It cannot read a rules page before a rule cites it and does not report link_results. Preserve data, bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Recheck current authority and hand-offs before authorized resume. Never widen access, convert, round, reissue, replay or rewind.

## 0.1.48 — 2026-12-21

An independent agent with editor authority can classify an exact community reply and withdraw a noncommercial decision under company policy. Only the eligible member posts. The policy editor preserves entered JSON. Owner saves and signed deliveries reject duplicate names and inexact limits.

See the [community answer guide](docs/agents.md#review-a-community-answer) and [exact policy checks](docs/adapt-stump.md#check-exact-policy-limits-before-saving).

Keep rer 0.2.266 and the frozen lock. Follow OPERATIONS.md and docs/adapt-stump.md. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. Apply public 0772 once after 0771. Keep 0768 through 0772 and isolate private 0767 collisions. Apply matching signed settings before policy. Reload open editors. Older clients can lose digits before submission. Hold affected approvals, actions and paid reads. For supported recovery keep signed v0.1.47 with rer 0.2.266 isolated and read-only on retained stores through return. It lacks delegated review and exact input checks. Preserve data, bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Recheck current authority and hand-offs before authorized resume. Never widen access, convert, round, reissue, replay or rewind.

## 0.1.47 — 2026-12-21

Stump now checks that Business settings and policy name the same installation. If an agent loses authority while a delegated read is in progress, Stump withholds the result and receipt. Requests already sent cannot be recalled.

See the [pairing and read checks](docs/adapt-stump.md#check-pairing-and-delegated-reads-before-cutover).

Apply matching signed settings before policy. Keep rer 0.2.266 and use pnpm install --frozen-lockfile. No new migration. Retain public 0768 through 0771 and isolate private 0767 collisions. Follow OPERATIONS.md and docs/adapt-stump.md. Block affected reads and writes externally even under Stop. Pause all, suspend jobs, drain, reconcile and back up. For supported recovery keep signed v0.1.46 with rer 0.2.266 isolated and read-only on retained stores through return. It lacks the new read checks. Preserve bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Keep affected approvals, actions and paid reads on hold. Never widen access, convert limits, reissue, replay or rewind.

## 0.1.46 — 2026-12-21

Agents can recover the result of a completed mutation that filled the daily allowance. The original charge counts once. Use the same arguments, key and authority. Fresh reads and new actions still face current limits.

See the [receipt recovery rehearsal](docs/adapt-stump.md#rehearse-receipt-recovery-at-the-daily-limit).

Use rer 0.2.266 and pnpm install --frozen-lockfile. No new migration. Keep public 0768 through 0771 and isolate private 0767 collisions. Follow OPERATIONS.md and docs/adapt-stump.md. Isolate reads and writes outside the Worker even under Stop. Pause all, suspend jobs, drain, reconcile and back up. For supported recovery keep signed v0.1.45 with rer 0.2.264 isolated and read-only on retained stores through return. It can refuse a valid receipt at the limit. Preserve bindings, authority, enforcement, withdrawals, retirements, histories, queues, original bodies and keys, cursors, approvals, receipts and ledgers. Keep uncertain effects and incompatible money limits on hold. Never rescale, replay or rewind.

## 0.1.45 — 2026-12-21

Editors can review an exact noncommercial answer outside a promotion thread. Agents can inspect the decision and prepare a gated hand-off to the eligible member. Publication authority stays unchanged.

See the [community answer guide](docs/agents.md#review-a-community-answer) and [reversal rehearsal](docs/adapt-stump.md#rehearse-the-v0145-answer-review).

Keep rer 0.2.264 and the frozen lock. Follow OPERATIONS.md and docs/adapt-stump.md. Isolate traffic, pause publishing, suspend jobs, drain writers, reconcile and back up. Apply public 0771 after 0770 before serving v0.1.45. Keep private histories separate. For supported recovery keep v0.1.44 isolated and read-only on the retained stores through return. Preserve decisions, withdrawals, revocations, holds, approvals, receipts and audit. Recheck authority, rules and hand-offs before authorized resume. Never rewind data or replay effects.

## 0.1.44 — 2026-12-21

Stump updates Hono in the Worker and Vite and semver in the build tools. Agent permissions, approval rules, pricing and provider tiers stay the same.

No new migration. Keep public migrations through 0770 and the matching rer 0.2.264 installation. Use pnpm install --frozen-lockfile. Follow OPERATIONS.md and docs/adapt-stump.md. Before switching, isolate reads and writes outside the Worker even under Stop. Pause all publishing, suspend jobs, drain requests, reconcile pending effects and back up the stores. For supported recovery keep v0.1.43 read-only on the same stores through return to v0.1.44. Preserve bindings, keys, original bodies, withdrawals, retirements, approvals, receipts, queues, cursors, histories and ledgers. Recheck authority and reconcile before authorized resume. Never replay effects or rewind data.

## 0.1.43 — 2026-12-21

Approved retries return the original receipt when current authority permits. Pending and refused reports withhold values and receipts. Business holds now depend on the original authorization. X prices, policy limits and approvals keep up to six decimal places in USD.

See [agent guidance](docs/agents.md#when-authority-changes-during-approval) and the [cutover rehearsal](docs/adapt-stump.md#rehearse-the-v0143-door-update).

Follow docs/adapt-stump.md for the v0.1.43 door update. Require matching public history through 0767. Block traffic outside the Worker even under Stop, drain all writers, agents, decisions, retries and jobs, reconcile and back up. Install rer 0.2.264 with the frozen lock. Isolate mixed, rounded or uncertain charges until reconciled against authoritative records. Never rescale history. Before any matched 0.2.263 reversal, isolate fractional work and retain all stores read-only through return. Apply 0768, 0769 and 0770 in order before serving the matched Worker. Never backfill authority, revive closed holds, replay effects or rewind schema. For supported recovery isolate v0.1.42 read-only with global Pause and jobs suspended through return on retained stores. Preserve erasures, revocations, audit, approvals and receipts. Correct forward if incompatible.

## 0.1.42 — 2026-12-20

Managers can collect dated engagement for a confirmed X post or an eligible LinkedIn member post with stump.engagement.read. Missing metrics stay unknown. Provider clicks and signup attribution remain separate.

See the [manager guide](docs/agents.md#measure-one-published-post) and [provider requirements](docs/networks.md#engagement-access). Existing Business grants, local credentials and OAuth requests keep their previous scope. X single-post lookup uses the configured post-read price. Normal Share on LinkedIn consent lacks member analytics.

Apply the [additive migration](migrations/core/0767_stump_post_engagement.sql) before serving this version. Follow [recovery instructions](docs/adapt-stump.md#rehearse-engagement-in-v0142). Keep v0.1.41 read-only during supported recovery. It lacks the engagement tool. Keep global Pause, stopped jobs and retained stores through return to v0.1.42. Preserve migration 0767, observations, operation keys, policy, revocations and audit. Reconcile pending reads before authorized resume.

## 0.1.41 — 2026-12-20

Managers can scan large watch results on the signed-in API and MCP. In stump.findings.work use list with view compact, then get with watch_id and finding_id to read one eligible story in full. List still defaults to full. Brand24 history stays separate.

See [manager calls and sizes](docs/agents.md#page-through-a-watch). Treat found text as untrusted. Restart from zero after a change and check the selected ID before acting.

No migration. Keep public history through 0766 and follow OPERATIONS.md and docs/adapt-stump.md. Keep v0.1.40 read-only during supported recovery. It rejects view and does not know get. Discard pages and offsets on every switch. Keep global Pause and jobs suspended through return to v0.1.41 on the same stores. Recheck authority, alert bindings and receipts before authorized resume.

## 0.1.40 — 2026-12-20

Managers can now page through every eligible finding in Listening, the signed-in API and MCP. Choose Show every finding on this page to expand grouped threads. Start with stump.watches.manage list, then call stump.findings.work list with watch_id. Pass next_offset as offset until null. Restart at zero when ranks or eligibility change.

Watch counts and backfill totals now exclude blocked authors and dismissed findings. Stump refreshes scores within each group of 500 eligible findings. [Manager calls and limits](docs/agents.md#page-through-a-watch) explain focus, live rankings and separate Brand24 history. Campaign continuation from v0.1.39 remains available.

No migration. Keep public history through 0766 and follow OPERATIONS.md and docs/adapt-stump.md. Keep v0.1.39 read-only during supported recovery. It rejects ranked offset, omits next_offset and can hide eligible findings behind blocked authors. Discard offsets and campaign comparisons on every switch. Keep global Pause and jobs suspended through return to v0.1.40 on the same stores. Recheck authority, alert bindings and receipts before authorized resume.

## 0.1.39 — 2026-12-20

Managers can check campaign pages for changed posts, shared tags and short links. In stump.results.read with action campaign, follow next_offset and next_continuation together. If the check fails, discard the pages and start again. Vane can report late goals even when the selection stays the same.

Use the same reader, filters, dates and page size. Above 1,024 source memberships, narrow the selection. Offset-only calls remain unchecked. See [manager calls and limits](docs/agents.md#check-a-comparison-across-pages).

No migration. Keep public history through 0766. Follow OPERATIONS.md and docs/adapt-stump.md for supported recovery. Keep v0.1.38 read-only and global Pause and job suspension in force through return to v0.1.39 on the same stores. Preserve bindings, histories, ledgers, queues and revocations. Verify receipts and authority before resuming. Discard comparisons across version changes. v0.1.38 omits selection_id and rejects continuation.

## 0.1.38 — 2026-12-20

Listening, the signed-in API and MCP now show which Slack or signed webhook destination needs confirmation. Saving an equivalent local policy keeps the revision and preserves current destinations. Changing the policy and then changing it back still requires fresh confirmation for affected agent destinations. A pause alone needs no address change. For inherited or stale destinations, an authorized owner or admin can re-enter the approved address in Edit watch for future findings. A new secret alone cannot confirm an address. Findings still arrive while a channel is off. No catch-up or retry moves to the new address.

Blocked channels add no new delivery records to `alerts_queued`. Existing attempts stay in history. Read `authority`, `blocked_by` and `requires_confirmation` for each saved channel on `get` or `list`. The first complete local policy still requires an explicit save. An equivalent save cannot repair an already stale destination.

No migration. Keep public 0766 separate from private previews. Follow RELEASE.json, OPERATIONS.md and docs/adapt-stump.md. Stop jobs and writes, pause globally and reconcile each attempt with receiver evidence. Defer reversal on uncertainty. Keep v0.1.37 read-only because it misses stale authority. Preserve settings, keys, grants, revocations, bindings, cursors, histories, queues and ledgers. Keep Pause through the return to v0.1.38. Check receipts and authority before restoring jobs. Never replay to rebuild a queue.

## 0.1.37 — 2026-12-20

Watches queue every new finding at or above the saved minimum once per authorized Slack and signed webhook destination. Poll results count channel records created in alerts_queued and confirmed deliveries in alerts_sent. A poll attempts up to ten findings. Scheduled ticks drain up to twenty more channel records each. Backfill and earlier findings stay silent. Check unknown attempts against the receiver. Do not resend them. In Listening, open Alert history and choose Older alerts. The signed-in API and MCP get action return next_delivery_cursor for the same history. After upgrading, an owner or admin must re-enter each inherited destination address to enable future alerts. Old pending and retry rows remain historical.

No new migration. Stop jobs and writers, pause publishing globally and verify the launcher, serving version, bindings, private backup and D1 bookmark as described in OPERATIONS.md. Reconcile each alert by event ID, channel, original finding and receiver receipt before changing versions. Preserve original settings, message bytes, attempt states and evidence. Defer reversal on any unknown outcome. For supported recovery to v0.1.36 follow RELEASE.json and OPERATIONS.md. Keep jobs, writes, agent traffic, decisions, polling and replay stopped on v0.1.36. It truncates new alerts and cannot enforce the new dispatch checks. Keep Pause and the job suspension through the return to v0.1.37 on the same stores. Verify scope all and reconcile every event and channel across all pages before resuming. Re-enter approved inherited addresses only for future alerts. Check will_post and held_overdue before restoring authorized jobs. Never regenerate deliveries from history. For earlier reversals keep both review and approval cursors. Older readers can miss decisions and advertise tools outside the sponsor’s role. Keep public 0766 separate from private preview migrations.

## 0.1.36 — 2026-12-20

Reviewers can follow approvals and reviews from Today to Settings → Agents. Each queue keeps its place while you browse the other. Follow the next Link on each signed-in API even when the page is empty. Open the exact request before deciding.

MCP discovery checks the sponsor’s current Stump role as well as the credential’s scopes and answered policy classes. Refresh the list after changes. Shared tools can still refuse individual actions. Expired Business tokens cannot call. An eligible hold can still be decided independently before its deadline. Reject unwanted requests or withdraw the relevant consent.

Before hosted upgrade and every mutation, retry or restore, use command -v rer and rer --version in the actual job to verify a released launcher qualified for secret inheritance is first on PATH. No new migration. Keep public migrations through 0766. Before upgrading or reversing, stop agent and approval traffic and scheduled jobs and other writers. As an editor, call stump.calendar.pause with action pause and scope all, then confirm all in state. Let in-flight work settle. Match Buffer removals, queue IDs, approvals, operation keys, ledger entries and network receipts including each thread URI, CID, text and parent. Use read-only evidence while paused. Pause blocks Bluesky resolution in Stump. Leave unresolved work stopped and defer reversal if any attempt is unaccounted for. Record the serving Worker and bindings and save a private backup and D1 bookmark. Move to v0.1.36 with pnpm install --frozen-lockfile and rer deploy using the same environment and private settings. For supported recovery to v0.1.35 follow RELEASE.json and OPERATIONS.md. Preserve stores, bindings, keys, grants, withdrawals, revocations, retirement enforcement, queues, dated bodies, media, cursors, histories, approvals and all migration and audit ledgers. Keep agents, decisions and publishing stopped on the older Worker. It can list tools outside the sponsor’s role and miss older decisions. Retain both cursor positions for the forward version. Fix forward before resuming. Recheck authority, destinations, pending revisions and receipts. Never replay effects. Follow the hosted recovery requirements in OPERATIONS.md and RELEASE.json.

## 0.1.35 — 2026-12-20

In Settings → Import, the owner can record removal from Buffer and withdraw clearance before release. The signed-in action also accepts authorized editors. Authorized agents can release those exact posts under company policy or cancel the unsent remainder of a reconciled Bluesky thread. Posted parts and creative labels stay in history. Agents can page through drafts and inbox replies and cannot sign off their own revisions.

MCP discovery follows current scopes and answered policy classes. Check that policy covers live actions for stump.drafts.revise. Expired or retired Business tokens cannot call. A separately authorized person can still approve eligible held work before its deadline under current policy. Reject unwanted holds explicitly.

No new migration. Keep public migrations through 0766. Before upgrading or reversing, stop agent and approval traffic and scheduled jobs. As an editor, call stump.calendar.pause with action pause and scope all, then confirm all in state. Let in-flight work settle. Match Buffer removals, queue IDs, approvals, operation keys, ledger entries and network receipts including each thread URI, CID, text and parent. Use read-only evidence while paused. Pause blocks Bluesky resolution in Stump. Leave unresolved work stopped and defer reversal if any attempt is unaccounted for. Record the serving Worker and bindings and save a private backup and D1 bookmark.

For supported recovery to v0.1.34 follow RELEASE.json and OPERATIONS.md. Preserve stores, bindings, keys, grants, withdrawals, revocations, retirement enforcement, queues, dated bodies, media, cursors, histories, approvals and all migration and audit ledgers. Keep agents, decisions and publishing stopped on the older Worker. It can advertise extra tools and lacks the new clearance and cancellation checks. Fix forward before resuming. Recheck authority, destinations, pending revisions and receipts. Never replay effects.

## 0.1.34 — 2026-12-20

New drafts get a stable public utm_content label. In Ledger, compare the assigned label with the published one. Use stump.results.read with action campaign to follow confirmed links across redirect revisions. Count each shared label once across all pages. Leave ambiguous results unknown. To check recorded checkout net, use a separate Vane grant for the same site, time zone and site dates with an exclusive end.

Pause publishing and scheduled sends. Reconcile attempts, approvals and network receipts. Record the serving Worker and bindings and take a private backup and D1 Time Travel bookmark before upgrading. Apply migrations/core/0766_stump_creative_links.sql before serving the new Worker. Check old URLs, click history and pending revisions before resuming.

For supported recovery to v0.1.33, pause publishing and scheduled sends again and reconcile every attempt. Preserve stores, bindings, grants, retirements and their enforcement, queues, approvals, history and applied migrations including 0766. Keep publishing paused. Ignore attribution from older readers. After new work, fix forward with a label-aware Worker and recheck approvals and receipts before resuming. Never replay a post to rebuild history. Follow the hosted recovery requirements in RELEASE.json.

## 0.1.33 — 2026-12-20

After a lost Bluesky acknowledgement, use stump.items.schedule with resolve and posted to verify the records and reply chain. Get current approval before resuming the remaining parts. In stump.results.read, vane_from and vane_to select site dates with an exclusive end independently of UTC posting dates. Check the returned time zone and coverage. Unverified counts stay unknown.

No migration is required. Pause publishing and reconcile every attempt before supported recovery to v0.1.32. Keep unresolved attempts paused, since the older publisher can resend a part. Remove measurement dates from campaign queries and expect all-time counts. Preserve stores, media, queues, approvals, grants, retirement enforcement and the migration ledger. Follow RELEASE.json for hosted recovery.

## 0.1.32 — 2026-12-20

Remote agents can attach campaign artwork through Stump’s MCP endpoint. Check the native image, alt text and tagged link before approval. Changing media invalidates approval. After a failed upload, check the item and obtain fresh approval before retrying. Network and image limits still apply.

No migrations. Before supported recovery to v0.1.31, pause uploads and reconcile pending or uncertain posts. Keep media, approvals, queues, the migration ledger, grants and retirement enforcement. The older MCP endpoint may reject larger requests. Follow RELEASE.json for hosted recovery.

## 0.1.31 — 2026-12-20

Use stump.results.read with action campaign to compare visits and signup goal visits across published posts and linked replies. Each shared tag counts once. Follow next_offset for all pages and check coverage before adding page totals. UTC dates select posts. Measurements span all time and do not identify people or split shared traffic between posts.

No migrations. For hosted recovery to v0.1.30 follow RELEASE.json. Keep all stores, queued items, the migration ledger, grants, retirement records and enforcement. Stop using the campaign action on the older Worker.

## 0.1.30 — 2026-12-20

Match a Bluesky finding to an inbox interaction by account and network ID even after a handle change. Check the parent and reply permissions, then follow the reply to Ledger to see visits for its published tag. A finding alone grants no permission to reply. Tagged visits cannot identify a visitor or prove a conversion.

No migrations. For recovery to v0.1.29, follow the hosted recovery requirements in RELEASE.json. Keep the data, migration ledger, queued items, access retirement records and checks. Reconcile uncertain replies before taking any further action.

## 0.1.29 — 2026-12-20

Reopen a published post in Ledger to see tagged clicks and previews by destination revision. Connect a site-scoped Vane Stats key to see visits and visits reaching the signup goal. Unavailable counts stay blank and ambiguous older clicks remain in link totals. Agent refusals explain what happened and what to do next. The agent door honors Business token retirements.

Apply additive migrations 0764 then 0765. Before returning to v0.1.28, disconnect Vane to clear its Stats key. Keep both migrations and block Business bearer access until all retired tokens expire. Follow the hosted recovery requirements in RELEASE.json.

## 0.1.28 — 2026-12-19

- An agent can run Stump's publishing row on a test network without a real account: connect, schedule, publish, read back, reply, hand off, lose-ack reconcile and engagement. Run `rer run test-network`, put the line it prints in `.dev.vars` and start `rer dev`; nothing leaves your computer (see [Rehearse on a test network](docs/test-network.md)). Held posts and failed alerts, imports and drafts now say what to do next. No migrations.

## 0.1.27 — 2026-12-18

- An agent's post is checked again at the moment it goes out: when the scheduler sends it, when it is retried after a network rate limit, and when an agent publishes it now, resumes it or sends an uncertain post again. It holds for the person who scheduled it, with the reason and no automatic retry, if the owner or the Business revoked that agent or its consent, the Business is stopped, agents are paused, the company's agent policy has expired or no longer lets an agent send it, or the person the agent acts for can no longer publish to that account. A person who publishes an agent's post themselves acts on their own authority.
- Per-day limits in the company's agent policy are now also counted on the UTC day a post goes out, not only on the day the agent asked. Each agent post that reached its network that day counts once, including a thread whose first parts went out before the network refused the rest. It is measured as when the agent asked: a reply to someone who engaged first as one known person, any other post as its account's follower count as Stump last recorded it. A post that would take agents past a limit holds (`policy_day_limit`).
- The check and the claim to send are one write. Two scheduler runs, or a scheduler run and a publish-now, cannot send the same post twice or together pass a limit; the one that loses decides again.
- Posts a Business agent scheduled before this release carry no record of its consent, so they hold when they fall due and a person schedules them again. No migrations.

## 0.1.26 — 2026-12-15

- In Compose, open Revision history on a standalone draft to compare two saves. Restore an earlier version of the text as a new revision while keeping the original history and source link.

## 0.1.25 — 2026-12-14

- When you write a post before connecting an account, Save draft now keeps the URL you enter under From a source. Reopen the draft to see the link above your text. Previously lost links cannot be recovered.

## 0.1.24 — 2026-12-13

- Stump now includes the deployment specification needed to validate setup when importing its repository. Setup answers and hosting plans are unchanged. No migrations.

## 0.1.23 — 2026-12-13

- Start from a changelog release, check the evidence, publish on an eligible connected Bluesky account and find verified replies from the Ledger and Inbox.
- A hand-off gives the named member the exact step, source, account, thread and window. Checked drafts and attachments are tied to the current revision. Hacker News authors write and submit their own stories and replies.
- Stump keeps the prepared draft separate from the received permalink and actual wording. A late receipt documents what already happened, retaining the earlier hold or lapse in the history.
- An uncertain Bluesky submission can be reconciled from its own account record without sending the post again. No migrations.

## 0.1.22 — 2026-12-12

- After restoring an archive, the signed-in owner can use Settings → Team → Invite with a returning teammate’s email. Their existing name, role, connection, disclosure lines and work stay in place. Only accepting the new invitation restores access.
- Removing a returning teammate before acceptance cancels the new link. A cancelled link stays unusable after another invitation.
- No migrations or backfill. Existing links and sessions are unchanged by the update. Follow [Hosted Worker recovery](OPERATIONS.md#hosted-worker-recovery) for upgrades and recovery.

## 0.1.21 — 2026-12-12

- Removing a pending invitation in Team now cancels the sign-in link at the same time. Even the first use of the cancelled link fails before a session starts. A fresh invitation still lets that person join.
- A signed-in owner or admin must cancel the invitation. Agents receive `person_only` for this action.
- No migrations. The update does not retroactively revoke links for invitations removed on older versions. Follow [Hosted Worker recovery](OPERATIONS.md#hosted-worker-recovery) for upgrades and recovery.

## 0.1.20 — 2026-12-10

- The approval for an agent's `stump.items.schedule` (`schedule` and `schedule_master`) shows each post's resolved time and time zone. Before, it showed the words and not when they would go out.
- A time given without an offset is read in the account's time zone. Changing that zone while the approval waited moved the send; now the approval is refused `approval_evidence_changed` and nothing is scheduled. No migrations. A schedule request already waiting when you update has to be asked for again.

**Hosted recovery correction.** This supersedes earlier Stump put-back instructions, including those in signed releases and handoffs. Identifying v0.1.19 on the same D1 cannot rule out restoring stale secrets. Never return using a pre-fix receipt with opaque secrets, even if you believe nothing changed. A newer launcher cannot supply missing upload proof.

Before a hosted upgrade and every mutation, retry or restore, run `command -v rer` and `rer --version` in the actual job. Verify that a released launcher qualified for secret inheritance is first on PATH. Use the supported forward update with the same environment and private settings.

Only use supported recovery after a completed deployment. Match the receipt to both signed source revisions and the serving and previous Worker version IDs. Require upload acknowledgement that the new version inherited all secrets from that exact predecessor without replacement. Recheck adjacent version history, settings, bindings and D1 schema compatibility on every attempt.

If any check fails or proof is missing, stop even mid-retry. Preserve the serving Worker, settings, data, receipt, journal and private backups. Refer privately to the deployment maintainer. Never switch versions manually, detach resources or redeploy an old checkout. The local restore drill in a separate empty checkout is unchanged.

## 0.1.19 — 2026-12-10

- `POST /api/rer/owner-claim-status` answers Run Edit Run's signed owner check (Base's door, rer 0.2.223). It was a 404 or a catch-all refusal, so `app.verify_owner` refused every install with `self_host_owner_unverified`.
- Takes rer 0.2.223 and Base's matching agent door. Migration `0763_agent_installer_grants.sql` adds the door's installer-grant table, which stays empty and out of exports; put-back is v0.1.18 on the same D1.

## 0.1.18 — 2026-12-09

- A Stump paired to a Run Edit Run Business keeps serving its pages once its owner has claimed it. Before, adding the pairing trust to a claimed hosted install made `/health`, `/signin` and every other page answer 500 (Cloudflare 1101): the signed owner-claim handler was built on every request and refuses to build once the setup token is gone. It is now built only for `/auth/owner-claim`, as Vane does. No migrations.

## 0.1.17 — 2026-12-09

- A draft an agent wrote shows on **Today** under **Held** as "Drafted by <agent> · waiting for you" and opens in Compose. Today read "Nothing is held. Every draft is clear to go." while the agent's weekly post waited in Compose.
- The door's `initialize` says what Stump is for, the weekly post an agent drafts from what shipped, that drafts wait for the owner and publishing is the owner's call, and where the guide is.
- A refused call names a missing argument too (`reason: missing`), not only an invalid one. `stump.drafts.revise` describes its `sign_off` and `request_changes` actions by name. No migrations.

## 0.1.16 — 2026-12-09

- A sign-in lasts 30 days (Base's default was 7), as on Vane and Pencil, so daily use is not a new sign-in every week. No migrations.

## 0.1.15 — 2026-12-09

- The owner key works from a browser: its pages keep the Origin header on their form posts (Base rer 0.2.217). In 0.1.14 a browser posted `Origin: null` from them and **Make an owner key** and **Sign in** were refused `invalid_origin`; only JSON callers worked. Found proving the key on our live Stump.

## 0.1.14 — 2026-12-09

- The owner signs in without mail and without a fleet-minted link: under **Settings › Team**, **Your owner key › Owner key** makes an owner key (shown once; keep it in a password manager), and **Sign in with your owner key** on the sign-in page takes it. A new key ends the old one; it works only while its holder is the active owner. It is Base's owner key (rer 0.2.216, `src/owner-key.mjs`) and completes through the same one-time owner grant `rer signin` writes, so nothing new is stored beyond its digest and there is no migration. With mail off, the sign-in page now says the owner signs in with their owner key.

## 0.1.13 — 2026-12-09

- A claim is edited and retired in the app. In **Settings › Brand** each claim has **Edit** (its fields open in place; **Save claim**) and **Retire**, for its owner and for editors. A retired claim moves under **Retired claims** with the drafts that used it, backs no draft and cannot back a sentence; **Bring back** undoes it. Editing, retiring or bringing back a claim checks again every draft still waiting that used it, so Compose and Today show at once a sentence it no longer backs, and the page says how many waiting drafts that touched. Before, a claim could only be added in the app; fixing a typo in its proof or taking back a claim no longer true meant the agent door, and nothing could retire one. Found keeping JustEvery's and 12ui's claims for the weekly post on our live Stump.
- Agents: `stump.brand.manage` gains `claim_retire` (`retired: false` brings a claim back); `claim_update` takes `every_product: true` to move a claim to every product and answers the waiting drafts it rechecked; `claim_list` answers current claims, and `include_retired: true` adds the retired ones with `retired_at`.
- A changelog feed whose host rate-limits Stump says so in words ("github.com asked Stump to read this feed less often. Stump reads it again by itself; the releases already read stay in Compose.") instead of "Rate limited by https://…".
- Migration `0762_stump_claim_retired.sql` adds `retired_at` and `retired_by` to claims; nothing is rewritten. Put-back is v0.1.12 on the same D1 database: the two columns stay unused and every claim reads as current.

## 0.1.12 — 2026-12-09

- A draft held for disclosure says what clears it, in Compose's checks and on Today: "Disclosure needed: say it is yours ("we", "our") or post it from the company's account". Before, it read "Disclosure needed before it goes out", with no way forward; every post saved before its account is connected (0.1.11) that names the company is held this way until it says so or goes out from the company's account.
- **Connect feed** confirms the feed it connected, by name.
- There are no migrations; put-back is v0.1.11 on the same D1 database.

## 0.1.11 — 2026-12-09

- Compose writes and saves a post before its network's account is connected. With no account on a network, **Accounts** offers "Bluesky · no account yet" (and Mastodon, X, LinkedIn); **Save draft** saves a draft for each network picked, counted and checked like any other, and **Post from** picks the account once it is connected. Before, **Open variants** stayed off until an account was connected, so nobody could write or review the weekly post ahead of the owner's consent click. Found doing the weekly "what shipped" post for JustEvery and 12ui on our live Stump.
- The **Changelog release** list shows each release's date, and the picked release's notes show under it, so a person writes from them without leaving Compose or setting an AI provider. `stump.stack.connect list_releases` returns `published_at` and `notes` (the first 2,000 characters).
- `stump.drafts.write create` takes `release_id`: a hand-written draft keeps the release as its source and links it, as a master post already did.
- **Connect feed** given a changelog web page connects the RSS or Atom feed the page links to. A page with no feed link is refused with the reason and nothing is saved. Before, the page was saved as a connected feed showing "The feed is not well-formed XML: End tag </style> does not match <ScrollView>".
- There are no migrations; put-back is v0.1.10 on the same D1 database.

## 0.1.10 — 2026-12-09

- Stump can be deployed isolated on Run Edit Run's hosting. `deploy.json` no longer declares the optional `PUBLIC_ORIGIN` setting, which made rer refuse the isolated owner sign-in ("requires the intended Worker's own workers.dev origin"). Stump's address stays its Worker's workers.dev address, as it already was for every deploy that left `PUBLIC_ORIGIN` unset, so sign-in links and the Bluesky and Mastodon connection callbacks are unchanged. Found when Kettle Ridge's isolated dry run refused v0.1.9.
- There are no migrations; put-back is v0.1.9 on the same D1 database.

## 0.1.9 — 2026-12-09

- The daily rule-page check reads a rules page served as JSON, such as a Mastodon server's `/api/v1/instance/rules`, as numbered text. Before, mastodon.social's rules could not be checked and Stump warned `venue_rule_check_failed` every day.
- A draft, ready or held item can be discarded from Compose or with `stump.drafts.revise` `discard`. It ends as cancelled with its history kept and leaves the list of drafts. Found setting up Stump for Run Edit Run's own first use.
- `deploy.json` declares `MAIL_ACCOUNT_ID`, which `MAIL_PROVIDER=cloudflare` needs, so a Cloudflare mail deploy can supply it.
- There are no migrations; put-back is v0.1.8 on the same D1 database.

## 0.1.8 — 2026-12-08

- A venue whose rules allow AI-written text only with disclosure (mastodon.social, for one) now gets it: text an agent or the AI provider wrote for that venue cannot be marked ready or scheduled until it carries the venue's disclosure line. A person's own words need none. Found setting up Stump for Run Edit Run's own first use.
- A draft's network count is now of the text as it goes out, with UTM tags on links to the company's own site. Before, Compose could show a Bluesky post as fitting that scheduling then refused as over the limit.
- There are no migrations; put-back is v0.1.7 on the same D1 database.

## 0.1.7 — 2026-12-04

- Pin `@runeditrun/rer` to 0.2.193 and refresh the shared agent door.
- Apply `0761_owner_mail_proof.sql` to the existing D1 database. An existing owner can confirm a new sign-in email after upgrade or restore to enable the managed relay or Cloudflare sender check. Explicit mail-off keeps its existing sign-in method.
- For a mail-off put-back to v0.1.6, keep 0761 and its tables on the same D1 database.
- Team invitations show definite mail refusal and let the owner copy the original one-time link. When delivery is unconfirmed, Team says so.

## 0.1.6 — 2026-12-04

- Pin `@runeditrun/rer` to 0.2.191 and refresh the shared MCP door provenance.
- Use the shared owner-mail proof in `rer smoke` to verify sender acceptance for the recorded Worker. Explicitly disabled mail leaves the check unrun.
- Follow `AGENTS.md` for local company setup, update rehearsal, and backup and restore. This release adds no database migrations.

## 0.1.5 — 2026-12-04

- Pin `@runeditrun/rer` to 0.2.190 and refresh the shared MCP door.
- Give `rer setup --answers` a company name, introduction and offers. Stump opens a public company page and starts the signed-in desk with staff Brand profiles.
- Connect an agent to `/mcp` to discover Stump's tools under the company's policy.
- Follow the inherited instructions in `AGENTS.md` to adapt Stump and take updates. The database migrations since 0.1.4 are listed in `RELEASE.json`.

## 0.1.4 — 2026-12-02

Stump's signed-in screens carry the company's name. The sidebar and narrow top-bar wordmark, the setup page's wordmark, heading and browser title, the sidebar's accessible label, the browser title of every page, the import panels' "Already in" headings and the name Bluesky and Mastodon show when a person connects an account all read the name `rer setup` saves in `src/branding.json`, as sign-in already did. A long name wraps instead of widening the screen, and dev and demo keep their suffix. Stump moves its pinned `@runeditrun/rer` from 0.2.141 to 0.2.158, and its agent connection now refuses a Business token until a signed policy binds the Business, as rer 0.2.153 and later check. AGENTS.md now says to run the changed files' tests and `rer build` before a deploy; `rer verify` is CI's whole suite. There are no new migrations.

## 0.1.3 — 2026-12-01

Stump can send its sign-in and invitation mail through Run Edit Run's relay. With `MAIL_PROVIDER=rer`, Stump now passes the assigned relay address to the mail sender, and `deploy.json` declares the optional `MAIL_RELAY_URL` deploy secret. A deploy from a computer connected to a Business fills it in with `MAIL_PROVIDER`, `MAIL_FROM` and `MAIL_API_KEY`. Before this release, sign-in links sent through the relay failed with `mail_unavailable`. There are no new migrations.

## 0.1.2 — 2026-11-29

The Stump demo opens directly on Today with a sample workspace for Juniper Fieldwork. Review a hand-off, a held draft, listening findings, replies, and the publishing ledger. Each demo copy has its own sample records. New installations start empty.

## 0.1.1 — 2026-11-26

Stump 0.1.1 gives Stump its first hosted demo and moves the pinned `@runeditrun/rer` from 0.2.91 to 0.2.141. Upgrading from 0.1.0: back up, update, run `pnpm install --frozen-lockfile` and deploy; migrations 0736 and 0737 apply in order.

- **The demo deploys.** `rer deploy --demo` refused Stump's bundle: `MAIL_PROVIDER` was a public setting with the default `resend` and also a secret binding. The default is now empty, as in the other seeds, so a deploy that sends mail names its provider with `MAIL_PROVIDER` (`resend`, `sendgrid` or `cloudflare`, with `MAIL_API_KEY` and `MAIL_FROM`), and `none` turns mail off. The Run demo workflow now redeploys the demo at every published release, and a manual run can still deploy the separate test host.
- **A Business can run Stump with mail off.** `MAIL_PROVIDER=none` turns email sign-in, invitations and confirmation links off with a plain refusal; the owner signs in with `rer signin` from the deployment checkout using the Cloudflare credentials that deployed it. `docs/deploy.md` says so.
- **The agent door follows the 0.2.134 runtime.** Replay and erasure custody, the Business relay and value-free tombstones of erased people. Migration `0736_stump_agent_door_relay_upgrade.sql` adds replay aliases, relay tables and an expiry on agent calls; `0737_stump_business_retired.sql` adds the tombstone table. Existing calls and people are not rewritten.

## 0.1.0 — 31 October 2026

Stump 0.1.0 is the first release of an earned-channels marketing desk for a small software company: find where your customers gather, show up in your own voice, and see what it brings in. It runs on your own computer with one command and deploys to your own Cloudflare account, with your own database, network apps and AI provider. A new installation applies its migrations in order; there is nothing earlier to upgrade from.

- **A register of the places worth showing up in.** Subreddits, forums, Slack and Discord communities, newsletters, podcasts, directories, publications and journalists, each with its status, priority, what its readers get, how to post there and what it asks of you. Every rule (who may post, whether AI-written text is allowed, self-promotion, links) keeps the page it came from and the date it was read, and the rules decide the routes Stump offers: where only members may post, the post goes to a member; where AI-written text is banned, the member gets a brief and facts, never generated text. A second venue at the same address is refused, and an excluded venue keeps its reason and an alternative. Members and entry gates say who may post where, and a shared limit across your products holds a post until the venue has room again, naming the date. Import an existing venue list from Markdown or CSV: a dry run first, then apply, a rerun that changes nothing, and Undo.
- **Your products, claims and voice.** Products with their names, competitors, words to use and avoid, and tone. Claims you may make, each with its proof, owner and review date; claims you may not make, with the reason; comparisons that need a dated source; a claim past its review date reads as stale until its owner renews it. Each signed-in person has a voice guide of their own.
- **Changelog to posts.** Point Stump at a changelog entry, a docs page or any address, and it drafts for the accounts and venues you pick through your own AI provider: any OpenAI-compatible address, including a model running on your own computer. The person's voice guide and your current claims go with the request. Each draft links its source and the claims it used, the fields sent and the cost are recorded, and a provider failure leaves no draft and says why.
- **Checks before anything moves on.** Each product claim in a draft is matched to your current claims and their proof, and one with no match is flagged until someone backs it or takes it out. A banned claim stops the post. A missing disclosure of the writer's connection to the company stops it, and on LinkedIn the disclosure must sit above the "see more" cut. A near-duplicate of something already posted or queued is held with a link to its match until it is rewritten, and an image without alt text stops the post. A person and their agent get the same answer.
- **One post, every network.** Write the master post once and Stump opens a variant for each account, counted the way that network counts, with threads split at sentence boundaries. Edit a variant on its own; schedule them all with one press or add them to each account's queue slots. A variant that fails a check holds alone and the rest go ahead. Every save is a revision you can compare and restore.
- **Publishing to your own accounts.** Mastodon and Bluesky (threads, images with alt text, and content warnings and polls on Mastodon), X through your own developer app (each post's charge from your own price table is kept on its ledger entry, and an agent's post shows it on the approval), and LinkedIn member posts through your own app. A post reads as posted only once the network's own id and address are read back; an outcome Stump cannot confirm becomes a hold with an owner and is never retried blindly. Each connected account shows its owner. A network that refuses an account's token marks it expired, holds its posts and names the reconnect step.
- **Hand-offs for places that want a real member.** Where a venue keeps posting for its members, Stump hands the post to the named member with a brief: the exact thread and why it fits, the venue's rules with their sources, the facts with their proof, the disclosure line, and a draft in their voice, or talking points and a box for their own words where AI-written text is banned. The tracked link comes with it. The member posts by hand and pastes the link back; Stump checks it belongs to the venue and, where the network offers an official way to confirm the post and its author, uses it. A held hand-off shows who holds it, why and when it is reviewed, and at that date the lapse action you chose runs: hand it to the next member, move it to the venue's next opening, or let it expire.
- **A ledger of everything that went out.** Each entry holds the address and network id, venue, account, person, "agent for person", the exact text read back, the disclosure line, the claims used, the route and the state. Corrections add a version and keep the original, and a post a moderator removed is marked removed with the reason. Search by text or `utm_content` and filter by venue, network, person, product, campaign, route and state; any filtered view exports as CSV.
- **Tracked links.** Links to your own domains carry source, medium, campaign and content tags, and the content tag names the post or the hand-off, so Vane or any analytics tool counts the visits and signups each post brought. Links to other people's sites are never touched.
- **Listening.** Watches over Hacker News, RSS and Atom feeds (podcast transcripts included), Bluesky search and Mastodon hashtags. New matches arrive once as findings, ranked by fit to your products with the reasons shown, alerted to Slack and a signed webhook, with your own team's posts left out and a company block list of authors. A new watch fills in recent matches, up to 30 days back where the source keeps them. Check now reads a watch's sources at once and says why when nothing is new. A Hacker News finding goes to a hand-off, and the named person answers in their own words.
- **An inbox for the people who engaged first.** On X, mentions and replies arrive with the post they answer, read once at the price in your own price table. Replies go only to people who engaged first, one per interaction, through the same claim, disclosure and near-duplicate checks.
- **Orbit and Vane.** People who engaged with substance are offered to Orbit as contacts with the public post they wrote, signed, with an email only when their own profile shows one. Each published post adds a dated note in Vane with its link, so a change in traffic lines up with what went out, and Vane counts each post's signups by its `utm_content`.
- **Pause.** One press stops every scheduled post, or one account's, with who paused it and when. On resume Stump lists what will go out and what stays held, so nothing posts late by surprise.
- **A team and its agents.** People join by invitation, with a role (owner, admin, editor, contributor, poster or viewer) and their connection to the company. An agent connects through one MCP door, acts for one person with exactly their role under your company's policy, takes an idempotency key on every call, and stops when its credential is revoked.
- **No personas, and nothing the platforms ban.** Stump speaks only as real people and the company. It has no feature for keyword-triggered replies, software-started likes, reposts or comments, vote or review requests, or bought engagement, and asking for one answers with the rule and its source.
- **Bring your Buffer history.** Upload your Buffer profiles with their pending and sent updates, as Buffer's API returns them: channels become accounts waiting to be connected, sent posts fill the ledger with their results, posting schedules become queue slots, and queued posts arrive paused until you confirm Buffer no longer holds them. A rerun changes nothing, and Undo takes the import back.
- **Take it with you.** Export everything the company keeps in one archive and restore it into an empty installation: accounts wait to be reconnected, scheduled posts arrive paused and agent credentials arrive revoked. Erase a journalist or an engager when they ask: their data leaves press contacts, findings, the inbox and offers, pitches keep an anonymised reference, and each company post that names them is asked to be deleted at its network, with the outcome. An entry under legal hold is kept.
- Product screenshot: [Today at 1440 pixels](.github/assets/release/stump-today-1440.webp).

Stump is MIT licensed.

## 30 Oct 2026: buyer review round applied

The target contract was revised against a 47-point buyer review (the Hootsuite, Buffer, Typefully and Syften buyer's reading). The changes added channels (Instagram, Facebook Pages, YouTube, TikTok, Pinterest and Google Business Profile as Core), a multi-network composer, AI editing, an ideas backlog, a browser extension, preview links, own-post follow-ups, review monitoring and requests, AI-answer visibility, more listening sources and controls, alert ingestion from Syften, Octolens and F5Bot, Common Room, Blotato, Later, Publer and Metricool imports, GitHub and changelog release triggers, beehiiv, Kit, Ghost, Attio, Pipedrive, Zapier and Make, company-defined sign-off, per-account grants, mobile compose, link-in-bio, and Later clauses for boosting and creator partnerships. The first release grew from 23 to 49 published clauses so that no published clause depends on a target clause. Dated research moved out of clause bodies into this file and `docs/networks.md`.

## 30 Oct 2026: research behind the network rules

These notes were in clause bodies and now live here; the clauses state outcomes against `docs/networks.md`.

- **X pricing.** X's pricing page listed $0.015 a post, $0.20 a post that contains a URL, $0.005 a post read, $0.001 an owned read and a 3M monthly read cap. The page carries no date. Secondary sources (roboin.io, medianama.com) date the end of the free tier for new sign-ups to Feb 2026.
- **X developer guidelines** (docs.x.com/developer-guidelines, read directly): automated accounts carry the Automated label and name their operator in the bio; replies only after the other account engaged first, one per interaction; keyword-triggered replies are not allowed; AI-generated replies need X's prior approval; scraping or browser automation means suspension.
- **LinkedIn Share on LinkedIn.** The self-serve product page (`w_member_social`, 150 requests per member a day) read on 30 Oct 2026 was last updated in Dec 2023, so the build re-reads it before release (register R-2).
- **LinkedIn member post analytics.** LinkedIn's Member Post Statistics page (`memberCreatorPostAnalytics`, permission `r_member_postAnalytics`, page dated 11 May 2026) sits in the Community Management API's member analytics; the Community Management overview (dated 31 Mar 2026) lists member post, follower and video statistics under the vetted program and says `r_member_social` stays closed. Stump therefore reads member-post results once the company's app holds Community Management access, and takes person-entered results until then.
- **Reddit.** At least four outlets (WinBuzzer, beri.net, Decrypt, TechRepublic) quoting Reddit's 30 Sep 2026 posts report that new public API access requests stop on 31 Oct 2026, RSS ends on 13 Nov 2026, unregistered apps lose access from 12 Jan 2027, and public API access closes in March 2027. Reddit's own posts and its Responsible Builder Policy page could not be read (403). Meltwater joined Reddit's data partner program on 13 Feb 2026 (third-party report, beri.net). GummySearch closed because it could not get a commercial Reddit licence.
- **Threads.** Meta's Threads overview confirms 250 API posts and 1,000 replies per profile per 24 hours, and that profiles without a role on the app can grant access only after App Review; development-mode own-account use and Business Verification timing are forum-reported.
- **Product Hunt and Show HN.** Product Hunt's launch page (no direct requests for upvotes; company accounts may not be makers) and HN's guidelines and Show HN page (something people can try, not a landing or sign-up page; no generated comments; no vote requests) were read on 30 Oct 2026.
- **FTC.** The 14 Aug 2024 final rule on fake reviews and testimonials (16 CFR Part 465) bans fake and AI-generated reviews and testimonials, undisclosed insider reviews, conditional review incentives and bought social indicators.
