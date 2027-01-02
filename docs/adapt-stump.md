# Adapt Stump to your business

Start with `rer dev` in a checkout of your own branch. Use the private local
sign-in link and finish owner setup if prompted. Stop the server with
`rer dev --stop` before changing or testing the edition. The [local launch
guide](../README.md#run-locally) covers pinned tools and Linux containers.

## Set up from company answers

From a fresh checkout, provide the owner email separately from the company's
public contact email. Save the answers as a private JSON file inside the
checkout, then run `rer setup --answers .seed/company-answers.json --non-interactive`
and `rer dev`. This example sets up a bike workshop.

```json
{
  "OWNER_EMAIL": "owner@example.com",
  "company": {
    "name": "Daybreak Cycle Workshop",
    "website": "https://daybreak-cycle.example",
    "email": "hello@daybreak-cycle.example",
    "about": "We repair commuter bikes in Portland.",
    "offers": [
      { "name": "Commuter Tune-up", "description": "Brake and gear adjustments for daily riders." }
    ]
  }
}
```

The installed home at `/` shows the company name, about text, offer names and
descriptions, website and public contact email when supplied. Use customer-ready
copy in those fields. The staff sign-in link opens the private outreach desk.
The claimed owner reaches Today directly and can review the imported offers
under Settings → Brand. Each supplied offer gets its own profile when the Brand
catalog is empty. The company website's domain also initializes link tagging
if it qualifies as an owned domain.

The installer records the first content in one transaction and only fills an
unset company name, empty product catalog and unset link rules. Repeating setup
preserves the installed home and subsequent staff edits. The home keeps a copy
of the supplied public text so edits to internal Brand profiles stay private.
Phone, address, prices, hours and team details are outside the public home.
Venues, social accounts and voice guides are managed through the signed-in
desk. Setup without company answers uses the regular owner confirmation and
Stump setup pages.

## Take a business from trial to handover

A trial `rer dev` saves a test owner and a database in that checkout. For
the business, start a second checkout at the same Git revision. Keep using the
original checkout to run the stock seed's tests. From the original root:

```sh
git worktree add --detach ../stump-business HEAD
cd ../stump-business
```

Copy the chosen example's branding and profile into their edition paths below.
For a long-lived company copy, create your company's branch in this worktree.
Then run the following from the **business checkout**, substituting the
company owner's mailbox:

```sh
rer install
rer run source:lock
rer setup --owner-email owner@example.com
rer dev
```

Use the Linux child reaper for setup as well as dev when required. In
`/app/setup`, enter **Company name** and **Product name**, leave each field
and wait for its saved message before choosing **Open Today**. The name in
the shell comes from branding. The company and product saved here belong to
Brand, and a product is required to prepare a hand-off.

The owner imports the incumbent's report under **Settings → Import**, and the
partner register under **Venues → Import a venue list**. Check each batch
against its destination before inviting staff. Use the [team role table](team.md)
to assign access. A Poster accepts the invitation and signs in before a
coordinator records their existing venue membership. These are separate steps.

The [Kettle & Crumb runbook](../examples/kettle-and-crumb/RUNBOOK.md) supplies
the two files to import, expected counts, a two-shift rota and a handover
check. Keep real exports, local sign-in links and installation archives in
private storage. Save the company's source configuration and source lock with
its revision for recovery.

## Set the installed app's identity

Set `name` and a six-digit hex `primaryColor` in `src/branding.json` before
starting a fresh checkout. This file supplies the initial values for the
existing `APP_NAME` and `PRIMARY_COLOR` setup fields. The Lobby, sign-in,
app shell and app onboarding use the name, and the app uses the color for
its accent. For a local trial on an initialized checkout, stop the server,
edit the file and restart `rer dev`. Use a fresh checkout to test what a
new installation receives.

The seed's run site has its own publishing configuration and copy under
`src/site/`. Adapt those files separately if your edition will ship a public
site.

## Set the venue wording and category

Edit `src/stump/profile.json` and restart `rer dev`:

- `venues.intro` and `venues.empty` supply the venue page's descriptions
  with and without records.
- Set `venues.category` to an object with a `label` and an `options` array
  of unique, trimmed strings, each up to 80 characters. The stock profile
  uses `null`, which hides the category picker. An unassigned venue has a
  blank category.

The category is available on the add and edit forms, the venue page and the
register. Venue search matches category text as well as name and URL.
**Export shown venues as CSV** includes the rows shown by the search and
filters, with a stable `category` header. For more than 1,000 matches, narrow
the view and export in groups. Use **Import a venue list** to bring those
summaries into another installation. Use an installation archive for a full
backup and restore.

The person and MCP doors share `stump.venues.manage`. Pass an option's exact
value as `category` to `create` or `update`, send `null` to clear it, and
use `q` on `list` to search. Old venues and imports without a category start
blank. A venue CSV can carry a category from another edition. Removing an
option preserves old assignments for reading, searching and export. The
edit form labels a saved value outside the configured list as retired.

## Set the hand-off default

Set `handoffLapse` in the same file to `expire`, `reassign` or
`next_slot`. This preselects the option on the venue's **Hand off** form and
sets the choice submitted by the **Listening** shortcut. People can override
the choice on the venue form. Existing hand-offs keep their saved choice,
and callers of `stump.handoffs.prepare` still send `lapse` explicitly.

The [Fernleaf example](../examples/fernleaf-field-services/README.md) shows
how to try all three changes. See the [domain guide](../src/stump/README.md)
and run `rer verify` when changing code. Browser shards install the headless
Chromium revision required by the checkout. If running a browser test directly
after the launch runner warmed up a different revision, prepare this checkout:

```sh
node node_modules/@playwright/test/cli.js install chromium-headless-shell
```

The domain test total appears before the runner finishes checking the emitted
Worker, hydration, the agent door and statement size. Wait for the exit status
of `rer verify`. If a time-limited run already passed the application tests,
the following runs the source shard and the runner's remaining checks using
the existing build:

```sh
SEED_VERIFY_SHARD=source python3 scripts/reap-local.py rer verify
```

On a host with a normal init, omit the Python prefix. The application shards
are declared in `verification.json`. Use the full command for a fresh release
check.

## Reverse a creative label upgrade

Pause publishing and scheduled sends. Reconcile each attempt against
network receipts and the ledger. Record the serving Worker and bindings,
take a private backup and capture a D1 Time Travel bookmark. Apply public
migration 0766 before serving the new Worker. Check historical URLs and
clicks and compare each pending approval’s summary, revision and tagged
text with the original before resuming.

To rehearse reversal, pause and reconcile again. On disposable storage,
open the previous Worker with publishing and scheduled jobs stopped.
Keep the forward schema and migration records, bindings, access grants,
retirement enforcement, media, queues, approvals and history intact.
Use the old reader only to check original records. Disregard its
attribution because it cannot interpret new labels or detect shared links.
After new writes, fix forward with a label-aware Worker. Check receipts
and approvals again before resuming. Never replay a publication to
reconstruct the ledger.

Follow [hosted recovery](../OPERATIONS.md#hosted-worker-recovery) and
[the release requirements](../RELEASE.json) for hosted installations.

## Update the agent queues and MCP discovery

Stump v0.1.36 uses the complete agent door from Base
`3964f76b29405d0099b0c2f28637044201cf0b04` with the existing Stump
adaptations. Keep scope checks (#964), queue pagination (#965) and
discovery (#967) together. Keep the copy record and edition lock current.
The CLI pin, dependencies and public migrations stay unchanged.

In `src/stump/agent-door/index.ts`, keep both callbacks. `currentScopes`
checks the local client and sponsor or retains the Business bearer’s scopes.
`filterTools` narrows the list using the live Stump role and the roles for
each agent action. Preserve native checks at call, approval and effect.
Shared tools may still have restricted actions. Stump disables subscriptions.

After building, run `node --test tests/stump/agent-*.test.mjs` with
Chromium available. Check both [queues](./agents.md#find-an-older-decision)
through empty pages and restart. Try a demoted sponsor with both credentials.
A held idea write refused after demotion can return `execution_failed`.
Check stored results before retrying. The Bluesky journey verifies a lost
acknowledgement before discarding the unsent part under standard and live
policy. Preserve the posted prefix, creative label and original history.

To rehearse reversal, stop jobs and agent and approval traffic, pause
publishing globally and reconcile in-flight work. Back up the installation
and open v0.1.35 on the same disposable storage with writes stopped. Keep
both cursor positions for the forward version. The old reader can miss
older decisions and advertise tools outside the sponsor’s role. Compare
grants, withdrawals, retirement enforcement, reviews, approvals, queued
work, original bodies, clearance, cancellation and ledger records. Fix
forward before resuming. Never replay effects. Follow the
[hosted recovery procedure](../OPERATIONS.md#hosted-worker-recovery)
and [release requirements](../RELEASE.json) for hosted installations.

## Check exact policy limits before saving

Reviewed 2026-12-21T09:09:28Z against Stump 0.1.47 (`18e0c495`) and
[Base #986](https://github.com/runeditrun/base/blob/a4296239a5b7a8d19e17061349beafafc770cedb/modules/agent-door/ADOPTING.md#preserve-exact-policy-limits).
Rebuild the Worker with `policy-input.ts`, `policy-store.ts` and
`page-style.ts` together. Keep rer 0.2.266 and migrations through 0771.
The door copy advances from `1435e2eb`. Compare each recorded origin path
at its own baseline, including the store at `12543341`. Keep all 14
adaptations, including owner setup without defaults and #984 pairing and
mixed reads. The new input adaptation uses Stump's existing decimal check
for monetary amounts. Counts still require exact nonnegative safe integers.

Reload **Settings → Agents** before editing. In **Edit policy document**,
leaving the field submits the original JSON. Older tabs, clients or signers
can round numbers or discard duplicate names before delivery. Neither a
valid signature nor a digest recovers missing digits or establishes units.
Check the original source before parsing, displaying or signing it.

On a disposable built installation, add these rules to a complete policy
with a blocked catch-all and no spend caps. Use separate local and paired
installations. Apply matching signed Business settings before policy.

```json
[
  {"id":"items","class":"external","do":"blocked","max":250e-1},
  {"id":"read","class":"money","seed":"stump","counterparty":"x","do":"blocked",
   "max":{"amount":0.005,"currency":"USD"},
   "max_per_day":{"amount":8589934591.999999,"currency":"usd"}}
]
```

- As owner, `PUT /agents/api/policy` with the complete document under
  `document`. Expect 200 and a count of 25. Money remains major USD to a
  millionth, including 0.000001. Currency comparison ignores case. Match
  provider `x` literally. The upper bound 8589934592 is excluded for money.
- For Business, `POST /api/rer/agent-policy` with the compact JWS under
  `policy`. Compare the success header `Rer-Adopted-Policy-Sha256` and the
  owner's `GET /agents/api/policy/head` field `head.policy_sha256` with
  SHA-256 of the original compact string.
- On each door try `1e-400`, `1.0000000000000000001`, `8589934591.9999999`
  and repeated names such as `"amount"` and `"am\u006funt"` in one object.
  Even with a revision digest matching the rounded or last value, expect
  400 `policy_document_invalid` at the field, no new receipt or adoption
  event, and unchanged policy and revision.

Run `tests/stump/policy-input.browser.mjs` and `tests/stump/money.test.mjs`
with `node --test` and the built parent directory in `STUMP_PRECISION_BASE`
and `STUMP_CAP_BASE`. Check submitted bytes and retained D1 evidence.
At 4500000000.000016 used plus 0.000011 against 4500000000.000027 daily,
direct and approved collection each charge once in separate fixtures.
Collecting an authorized completed result keeps the original evidence.
A new read at exhaustion stays blocked.

For uncertain source or undo, **hold affected approvals, actions and paid
reads**. Isolate ingress, agents, retries, jobs, writers and outbound access
externally before switching. Drain in-flight work. Pause alone cannot protect
an older build. Restore the matching parent Worker, copy record and source
lock together under isolation. Inspect retained storage directly. Keep
settings, Stop, withdrawals, erasures, policy head, approvals, histories,
audit, usage and receipts intact. Return the rebuilt candidate to the same
store behind isolation. Compare evidence and recheck current authority and
native access before reopening. [Reconcile money](#reconcile-money-before-opening-the-door)
with the owner. Keep unresolved work held. Never convert, round, reissue,
replay, widen access or rewind storage.

## Check pairing and delegated reads before cutover

Reviewed 2026-12-21T08:01:32Z for #984 on Stump 0.1.46. Keep rer 0.2.266, the
frozen dependencies and migrations through 0771. Rebuild the Worker with
the [Base pairing and read changes](https://github.com/runeditrun/base/blob/1435e2eb2884e97153e736e4d038c153f3d0a8d8/modules/agent-door/ADOPTING.md#pairing-and-read-authority).
Only the recorded agent door moves from `80829a2f` to `1435e2eb`. Compare
each adaptation by its own revision and origin path in `base-copies.json`.
Keep all 14. The policy store preserves owner configuration and exact price
parsing. Execution and the pipeline check mixed `readsFor` actions too.
The tool context carries a request-only check for site redirects. Preserve
the native role, scope, erasure and target checks. Keep the audit prerequisite
and `!reads` restriction for completed claims described below.

1. Apply signed Business settings **before** policy. Compare issuer (`iss`),
   canonical app origin (`aud`), installation ID (`sub`) and Business ID
   (`business`) with the intended pairing. For example, settings for Business A
   and a first policy for B yield `409 policy_stale`, with no adoption event.
   Isolate a mismatch externally and reconcile the signed sources with the
   owner. Never edit claims, clear a head, remove exclusions or reset Stop.
   The delivery signature can expire while applied settings remain valid.
2. In a disposable built installation run
   `node --test tests/stump/read-authority.test.mjs tests/stump/report-approval.test.mjs tests/stump/agent-discovery.test.mjs`.
   Check discovery and populated results, then withdraw authority during a
   read. Expect no result, resource links or receipt. Retiring only the polling
   grant permits a fresh authorized poll of a still-valid original. Retiring
   the original ends that approval. Restore access with a new authorized
   request where allowed. Stop retains the subject mapping and accepts
   matching signed controls but still denies Business reads.
3. Allow for disclosures already made. A remote site can see a request that
   left before withdrawal. The Worker cannot recall delivered data or see
   changes still in transit. Authorized people retain decision and audit
   evidence. Independent credentials remain subject to their own grants,
   native permissions, configured policy and Pause.
4. For reversal retain the built pre-change 0.1.46 at
   `657b0b1514b09cb18282c7d848842070ed8abaab` with its own frozen install.
   Run `STUMP_CAP_BASE=/absolute/path/to/retained-46 node --test tests/stump/money.test.mjs`
   from the candidate. The completed approval journey switches the same
   disposable storage to the retained build, compares D1 without Worker
   requests, then returns to the candidate and collects the original receipt.
   Confirm one observation and charge at equality on each path, with the
   original review for direct execution and original receipt for approval.

Follow [hosted recovery](../OPERATIONS.md#hosted-worker-recovery). Pause,
drain and block ingress, agents, retries, approvals, jobs and writers outside
the Worker before switching. Keep the retained build externally isolated
and storage read-only even under Stop. It lacks these read checks. Preserve
both heads, denials, bindings, approvals, claims, audit, usage and observations.
Return under isolation, compare retained evidence, check current authority
and obtain owner approval before reopening. No replay, backfill, rescaling
or reissue is required or safe.

## Check setup names when updating from v0.1.79

You can type while Stump reads **Company site**. It suggests a name for
each untouched, empty field. Check the suggestion, especially if the title
contains a colon followed by a space. Stump uses the part before it.
Leave each edited field and wait for the tick beside the intended name.

1. Follow the [local update steps](../OPERATIONS.md#update-a-local-installation).
   Keep the current records, erasure history and settings. Switch the Worker
   and assets together, then refresh open tabs so the old form cannot save.
2. Check **Settings → Brand** for products named after a page title. A late
   site reply could also have created a second product. Nothing is renamed,
   merged or removed by this update.
3. With one company name and one product, open `/app/setup`, correct each
   wrong name and press Tab after each change. Wait for the saved names,
   reload and check the names and the product link in Brand.
4. With multiple products or company names, check with the owner first.
   Setup shows the first product by name. A company edit replaces the list
   of company names. Use `stump.brand.manage` with `product_list` to check
   IDs, names and URLs. Match claims and drafts to the right product before
   any correction. Use `product_update` with the confirmed ID or
   `company_update` with the complete approved list. Leave uncertain
   duplicates in place.

**Return to signed v0.1.79 for local inspection only.** Stop writers, jobs,
agents, timers and retries. Drain writes and back up. Pair that Worker with
its own assets on an isolated, read-only copy of current stores and erasure
history. Compare the saved names and links. Do not fill in setup there.
A late answer can overwrite names again. Discard the copy and repair
forward. Never restore an older backup over current data or replay requests.
For [hosted recovery](../OPERATIONS.md#hosted-worker-recovery), follow the
hosted procedure.

## Check sent posts when updating from v0.1.81

The v0.1.81 guidance was wrong about links staying on one account.
A reused post ID could replace a different account's post and carry over
figures or even a TikTok link. Updating leaves applied imports as they are.

1. Keep the original files. Hold any file that reuses IDs. With the owner,
   check `stump.data.import` → `import_status` for source `posts`. Finish a
   verified running import on the old build. To take back an unsafe one,
   use `import_apply` with its `plan_id` and `undo: true` and check the result.
   Do not switch mid-job. Decline outstanding approval requests and cancel
   waiting reviews with the same Undo action on the waiting plan.
2. Stop writers, agents, timers, jobs and retries, drain writes and
   [back up](../OPERATIONS.md#back-up). Follow the [local update
   steps](../OPERATIONS.md#update-a-local-installation). Keep rer 0.2.282,
   frozen dependencies and migration 0779. Switch Worker and assets together,
   then refresh clients. Check version, permissions and scheduled work.
3. Compare past exports from each tool by post ID across accounts. Check both
   accounts in the Ledger against the originals for missing entries, wrong
   words, links, campaign or figures. Check rankings with `stump.ledger.search`
   and `rank_by: "impressions"`, including the unmeasured count. A transferred
   figure may have no earlier-report label. If the latest posts import was
   affected, review the whole batch before Undo. It can remove other records
   in the batch and keeps local edits. Check both accounts again. For an
   older or uncertain case, hold the file and reconcile with the owner.
4. [Give different posts distinct IDs](ledger.md#when-a-posts-file-uses-a-sent-posts-id-again).
   Preview again with `import_plan`. A waiting review from an older build
   that includes sent posts and changes records cannot start, even after
   approval. Use the new plan ID. Check new and changed counts and inspect
   every change before approving. Check both accounts after applying.

## Go back from v0.1.82 to v0.1.81

Resolve running imports and cancel pending reviews first. Stop all writers,
agents, timers, jobs and retries. Drain writes and back up. Verify signed
v0.1.81 and switch its Worker and matching assets together on the latest
stores, files, settings and erasure history. Refresh clients and check the
version, Ledger, rankings and jobs. No migration needs reversing. Never
rewind, restore an older backup over current records or replay work.

Hold affected posts imports on v0.1.81. A reused ID can transfer figures
and links again. Return to v0.1.82 with the latest state before previewing
corrected files. For a hosted Stump follow [hosted
recovery](../OPERATIONS.md#hosted-worker-recovery).

## Check Buffer and posts files when updating from v0.1.80

On v0.1.80 or earlier, a later Buffer file or posts file (Metricool, Later and
other tools) replaced all figures of a post. One it left out was erased, and the
post could drop out of rankings. Stump now keeps it and names it as from an
earlier report. A post's link and network ID, which such a file also cleared,
stay too. The update does not bring back figures or links already erased.

1. Before updating, finish a Buffer or posts import that has started. One still
   waiting for its owner and updating records is refused after the update. Plan
   the file again instead.
2. Stop writers and [back up](../OPERATIONS.md#back-up). Follow the [local
   update steps](../OPERATIONS.md#update-a-local-installation). No new migration
   is needed.
3. Find posts that lost figures and bring them back as in [Restore missing
   figures](ledger.md#restore-missing-hootsuite-figures).
4. Find Buffer and posts entries without a link in the Ledger CSV. Undo of the
   import that cleared it restores it, or a later file that has the link.
5. A Hootsuite report without **Post URL** replaced a saved profile link with a
   general link to the same post. A later report with **Post URL** restores it.

## Go back from v0.1.81 to v0.1.80

The loss returns on v0.1.80 for every file applied there: a Buffer or posts file
erases figures, links and network IDs it leaves out, and a Hootsuite report
without **Post URL** replaces a saved link. The approval shows counts again.

1. Stop writers, agents, jobs, timers and retries, drain writes and back up.
2. Switch the Worker and its assets together to signed v0.1.80, on the same
   current stores. There is no migration to reverse. Never restore an older
   backup over current records and never replay work.
3. v0.1.80 reads the kept figures, their names and the kept links, and can undo
   an import v0.1.81 wrote.
4. Apply no Hootsuite, Buffer or posts file there. Cancel a review that waits,
   return to v0.1.81 and review the file again.

For a hosted Stump follow [hosted recovery](../OPERATIONS.md#hosted-worker-recovery).

## Check Hootsuite figures when updating from v0.1.78

On v0.1.78 or earlier, a later Hootsuite report with an empty cell, a dash or
no column for a figure erased the saved one. The post could drop out of
rankings. An owner approving an agent's import saw only how many records
change. Stump now keeps the saved figure and names it as from an earlier
report. The update does not bring back figures already erased.

1. Before updating, finish a Hootsuite import that has started. Cancel a
   waiting review that updates posts if its owner agrees. After the update
   Stump refuses it, also if the owner approves an agent's earlier request.
   Review the file again instead.
2. Stop writers and [back up](../OPERATIONS.md#back-up). Follow the [local
   update steps](../OPERATIONS.md#update-a-local-installation) with rer
   0.2.282 and frozen dependencies. No new migration is needed.
3. Find posts that lost figures. Rank Ledger by impressions through an agent
   and read `unmeasured`, or compare the Ledger CSV with your Hootsuite files.
4. If the report that erased them was the last Hootsuite import, choose
   **Undo last import**. Its figures come back. Review and apply the same file
   again. Otherwise follow [Restore missing Hootsuite
   figures](ledger.md#restore-missing-hootsuite-figures).
5. Read a kept engagement rate as the rate of its earlier report. Agents can
   check `results.from_earlier_report`.

## Go back from v0.1.79 to v0.1.78

**Local inspection only.** The loss returns on v0.1.78. A Hootsuite report
applied there erases every saved figure it leaves out. Reviewing the last
applied file again there offers the same loss. **Undo last import** of that
import brings the figures back, on either version.

1. Stop clients, writers, agents, jobs, timers, retries and queue reads.
   Drain writes, back up and keep the current stores and erasure history.
2. Pair signed v0.1.78 with its own assets on an isolated, read-only copy of
   those current stores. It reads the same figures without saying which come
   from an earlier report.
3. Import, approve and undo nothing there. Never restore an older backup over
   current records or replay a request. Discard the copy and repair forward.

For hosted installations follow only [Hosted Worker
recovery](../OPERATIONS.md#hosted-worker-recovery).

## Check mixed X imports when updating from v0.1.77

On v0.1.77, importing Sprout Social after Hootsuite could duplicate an X
post. In the other order an older import could skip the shared post and
leave a gap after Undo. The update leaves those entries and receipts intact.

1. Preserve pending reviews and their owners’ decisions. Finish valid work
   or cancel a review only if its owner intends to discard it. A review made
   before the new check may need to be cancelled and prepared again. Never
   use an earlier approval to apply a repair.
2. Stop clients, agents, writers, timers, retries, publishing and queue reads.
   Drain writes and [back up](../OPERATIONS.md#back-up) the current stores,
   erasure history, files, settings and source. Keep the original reports and
   venue list privately. Follow the [local update steps](../OPERATIONS.md#update-a-local-installation)
   with rer 0.2.282, frozen dependencies and migration
   `0779_stump_tone_reviews.sql`. No new migration is needed.
3. Export **Ledger**. Match by network and `network_id`. Count each X post
   once and check totals and rankings already shared. Different reports can
   measure the same post at different times. Leave other networks separate.
4. For a new pair, review and apply the second file even if every post is
   shared. The first entry stays visible. Stump saves the second report’s
   evidence separately. If Undo removes the first entry, check that the
   surviving source supplies its own words, link, date and results in
   Ledger and the CSV. Check the weekly totals. Undoing the second import
   leaves the first entry in place.
5. **Previously skipped post.** In **Settings → Import**, review the exact
   file from the latest applied import of the surviving source. Check each
   previously skipped X ID against both original reports and receipts.
   Expect a shared post while the first entry remains, or a new post only
   after a verified withdrawal. A missing row or an earlier explanation
   alone proves nothing. Require a fresh review with no other additions or
   replacements. Check the result against Ledger. Undoing this repair can
   reopen the gap and prevents the same repair from that earlier receipt.
6. **Two entries already exist.** Reimport alone cannot merge them. Compare
   all affected posts, corrections and receipts on an isolated copy of
   current data. Only consider undoing the later import if it is still the
   latest for that source, the owner agrees and every change is accounted
   for. Undo covers the whole import and keeps edited entries. Review the
   same file again and check every count before applying.

Keep later changes, removals, erasures, receipts and competing reviews.
If the exact latest file is unavailable, the evidence is ambiguous or
someone else is working on the same posts, stop and reconcile forward.
Never substitute an older export to fill a gap.

## Check held venue posts when updating from v0.1.77

A post held for being outside a venue’s promotion thread could still show
that thread after the venue banned promotion. The venue page, person API and
agent reads now give the current blocking rule and its source. The original
hold and earlier rule changes stay in history.

1. Match the venue’s full address and the draft ID. Read
   [why it was chosen](venues.md#revisit-a-venue-decision) and check the
   current rule at its source. Keep the post on hold while promotion is banned.
2. If a specific thread is permitted again, choose **Target this thread** in
   [Compose](compose.md) or use the [agent steps](agents.md#revisit-a-held-venue-post).
   The same words become a new revision. Check **Saved target** and get any
   fresh tone review. This step approves, schedules and posts nothing.
3. Export the venue list again if a colleague needs it. `venue_path` leads
   back to the decision in this installation. A file exported before this
   version has no such path. Keep the original list privately. Neither file
   is a backup or permission to post.

## Go back from v0.1.78 to v0.1.77

**Local inspection only.** Keep the current installation intact. For hosted
installations follow only [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery).

1. Stop clients, writers, agents, publishing, jobs, timers, retries and
   queue reads. Drain writes. Preserve pending reviews, back up again and
   keep the latest stores, erasure history, settings, source and files
   together. Keep migration 0779, later edits, original private reports and
   venue lists, receipts, approvals, releases, reservations, holds and stops.
2. Pair signed v0.1.77 with its own assets **only on an isolated copy of
   those current stores and erasure history**, for read-only inspection.
   Keep writers, timers and queue reads off. Never restore a pre-update
   backup over current records or replay a request.
3. Keep mixed imports isolated. v0.1.77 can read Ledger but expects each
   report to own a separate entry. While one entry is shared, checking the
   second report can show a Sprout Social mismatch or a Hootsuite HTTP 409.
   This does not establish a missing post. Do not import, approve or undo
   there. v0.1.77 can create duplicates again.
4. Recheck current rules at their source. v0.1.77 can show the old thread
   after a ban and retain that target if a draft moves to another venue.
   Leave those drafts held. Do not return to v0.1.76. Even reading its
   queue can cancel a later save.

Discard the inspection copy. Resume only on the current paired version or
a corrected successor after checking the retained evidence, permissions,
stops and current rules. If in doubt, leave the work paused and repair forward.

## Protect drafts when updating from v0.1.76

**Preserve the drafts before opening Today or Hand-offs.** Both read the
queue. So does `stump.desk.read handoffs` even with **Look only** access.
A queue read, a brief read or a scheduled check can act on a due time
or a hold’s review date. On v0.1.76 a job without a recorded draft
revision can show a later save as checked. Expiry, reassignment or **Skip**
can cancel that save. This can affect a new hand-off started from text as
well as one brought forward from an older version.

1. Ask members to stop posting and using downloaded copies. Keep any unsaved
   edits privately. Close clients and stop writers, agents, publishing,
   scheduled work and retries. Drain writes and stop the app. A publishing
   pause alone cannot prevent a queue read. [Back up](../OPERATIONS.md#back-up)
   the current installation, source and settings privately. Leave it stopped.
2. From the stopped copy, match each job and member to the draft ID, saved
   revisions, wording and files. Preserve the job history, any recorded
   draft revision, due time, lapse action, hold reason and review date.
   Check outstanding copies and actual posts with the member against receipts
   and the ledger. Keep uncertain work paused. Do not skip a job or repeat
   a request to find out what happened.
3. Keep signed v0.1.76 and its assets for recovery. Follow the
   [local update steps](../OPERATIONS.md#update-a-local-installation)
   with rer 0.2.282 and the frozen dependencies. Keep migration
   `0779_stump_tone_reviews.sql` and all decisions. There is no new migration.
   Older installations must account for intervening changes. For a hosted
   installation follow only [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery).
4. Switch to the new version with its matching assets. Reload clients, check the
   serving version, permissions and tools, then compare the same IDs in
   **Compose → Drafts**, **Hand-offs** and **Ledger** with the saved record.
   A due action may already have run. Check its history before taking action.
   The update leaves existing cancellations and receipts in place.

For example, a member’s brief started with revision 1 and no recorded
revision. As long as the same draft is still at revision 1 with matching
words, it can pass the posting checks. If an editor saves revision 2 in
Compose, even with the same words, the old job loses its checked copy,
tagged link and downloads. An expiry or a confirmed unposted Skip frees
that reservation. The editor can still save revision 3 on the same item.
With a recorded revision, only that exact revision is covered. Skip,
expiry and reassignment can cancel a covered draft. A move to the next
slot can keep it reserved.

Check [what the member posted](handoffs.md#when-a-saved-draft-changes)
before resolving a withdrawn job. If they posted, have them record the
existing link. If they confirm nothing went out, skip the withdrawn job
with a reason. Recheck [the saved item and its reservation](agents.md#hand-off-a-saved-post)
and prepare the reviewed revision separately. Preserve personal holds
and their review dates. A tone-reviewed draft needs fresh independent
approval and a separate release after an edit or restore. Neither queues
a post.

## Keep the named connection when updating from v0.1.76

Stump uses [Base’s corrected `own-key-connection.ts`](https://github.com/runeditrun/base/blob/48c3e06b3fc3ba5992758112be25fda97fd38ad4/modules/agent-door/own-key-connection.ts).
It turns off terminal echo before asking for the key. The earlier 0.2.287
block could show a fast paste. Discard saved blocks and reload the updated
page. If the terminal showed the key, stop it in Stump immediately.

The directory copy in `base-copies.json` keeps its original baseline.
Keep the generator intact alongside Stump’s adaptations of the
[0.2.287 setup](https://github.com/runeditrun/base/tree/71d0013214e9ea969cc97ad0ac8375b29382b822/modules/agent-door).
Preserve the ID and token checks in `own-keys.ts`, the handover and saved
names in `own-keys-page.ts` and `own-key-script.ts`, both access choices,
owner proof and policy checks. Run `tests/stump/own-keys.test.mjs` against
the build after reconciling local changes.

The full Base comparison still flags 55 matching files outside the copy
records, including 20 migrations, all unchanged since v0.1.76.

The update leaves existing keys and client entries in place. Never run
a command containing a key. Stop any key used that way immediately and
remove the old client entry separately. Update Stump and reload
`/agents/keys`. In a private browser, follow [setup and replacement](agents.md#replace-or-retire-a-key).
Compare the full agent IDs and rules, including limits, before using a
replacement. Check the exact new connection name and address after a
restart. A stopped key’s waiting requests cannot run. Keep its scheduled
posts on hold and reconcile them with the queue. A new key cannot take
over a decision.

## Check directory posts when updating from v0.1.76

First [protect drafts and switch versions](#protect-drafts-when-updating-from-v0176).
This update changes how Stump reads existing evidence.

1. Discard open campaign comparisons. On a disposable copy with fictional
   listings and test measurements, check [Link traffic](ledger.md#link-traffic).
   A recorded plain link gets no figures. A retained tag with no visits
   can show zero. When another listing still uses a corrected listing’s
   tag, find that tag on the remaining post. Its assigned label stays in
   the CSV. A permalink alone cannot establish which link appeared.
2. Start a [fresh comparison](agents.md#compare-campaign-traffic) at offset
   zero. Check each source, the site dates, time zone and coverage. Repeat
   from the start after a correction. Count each measured tag once, even
   across pages. Keep any split during shared use unknown.

## Go back from v0.1.77 to v0.1.76

1. [Stop and preserve the latest drafts](#protect-drafts-when-updating-from-v0176)
   again before any queue or brief read. Keep migration 0779, receipt versions,
   approvals, releases, reservations, holds, schedules and job history.
   Reconcile every job with the member’s copies and actual deliveries.
   Check what could run on restart. Keep uncertain work stopped.
2. **Keep affected jobs out of v0.1.76.** An unpinned hand-off can again
   show a later save as checked. Even a read can run a lapse that cancels
   it. Keep old clients, agents, queue and brief reads, Skip, automatic
   refreshes and timers away from these jobs. A personal hold can lapse at
   its review date. Even **Today** reads the queue. If you cannot isolate
   the work or identify the revision, keep the old app stopped. Use
   v0.1.77 or a corrected successor to resolve it before resuming.
3. For a local return use signed v0.1.76 with its own assets on the same
   current store. Keep settings and bindings. Compare permissions, decisions
   and jobs against the preserved records under isolation. Never rewind data,
   mix writers or replay jobs, requests or posts. Do not use an older backup
   to undo a cancellation. Keep stopped keys stopped. v0.1.76 does not
   show the new connection names. Use the verified name and address in
   your client. Never run the old Claude Code command or recreate a
   connection from it. If a new key is needed, wait for the updated page.
4. Discard all comparison pages. v0.1.76 can credit a stripped tag, hide
   a real zero or miss a tag used by another listing. It can accept an old
   continuation after the poster corrects the text. Check the posted words,
   versions, actual tags and short-link history manually across all uses
   and dates. Leave unresolved figures unassigned.

For hosted installations follow only
[Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery).

## Check a saved post when updating from v0.1.75

Keep rer 0.2.282, the frozen dependencies and migration 0779. There is no
new migration. Keep the signed v0.1.75 source and assets. Follow the
[local update steps](../OPERATIONS.md#update-a-local-installation).
Finish edits, settle approvals, close tabs, pause agents and publishing,
suspend jobs and drain writes. Reconcile hand-offs with actual deliveries
and [back up](../OPERATIONS.md#back-up). Start the new Worker with its own
assets, reload clients and check the current permissions and tools.

Try the following on a disposable local copy with fictional people, no
connected accounts and mail captured locally.

1. Save two posts with the same words. At a venue that requires the member
   to write their own words, prepare a facts-only brief from one of them.
   In v0.1.76, pass each `item_id` to `stump.desk.read draft` or
   `stump.drafts.revise get`. Only the source of the brief has
   `delivery_reserved: true`. It can have no visible `handoff`. A reader
   without hand-off access still cannot open the job.
2. Recheck after a change. A held job keeps the reservation even if a new
   save withdraws its copy. Confirm that the member never posted it before
   skipping an unposted job with a reason. Read the same ID again. A skipped
   job remains in history but frees the reservation. A false result describes
   that read only. Check the revision, review and all other holds again.
3. For a separate pair of identical posts, choose **Hold for tone review**
   at first save. Have an independent editor return just one. In
   [Compose](compose.md#hand-the-saved-post-to-its-member), match the ID and
   revision, read the feedback, save new wording and ask for review again.
   Check the earlier decision against the original words. The other post
   should still be waiting. Approval and release each leave the queue alone.
   [Prepare the exact revision](agents.md#hand-off-a-saved-post) separately.

## Go back from v0.1.76 to v0.1.75

1. Stop writers and jobs as above. Keep a private record of draft IDs,
   revisions, reviews, reservations, job IDs, hold reasons and review dates.
   Back up the latest store with its matching source. Keep migration 0779
   and all history. Do not rewind the store or replay a request.
2. Locally, use signed v0.1.75 and its matching assets on the same store.
   Reload clients. The tone hold still works. This version omits
   `delivery_reserved` and gives less guidance on who should revise a post.
   Match the ID, revision, saver and feedback on the open draft.
3. A visible hand-off is evidence of a reservation. Without either the
   field or a visible job, the answer is unknown. Keep affected work paused
   until someone with access reconciles the hand-offs, including facts-only
   briefs, or return to v0.1.76 and read the saved post again. Compare the
   reviews, jobs, holds and actual deliveries before resuming.

For hosted installations follow only
[Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery).
Do not use a v0.1.74 writer. It can prepare a draft under review.

## Rehearse an optional tone hold from v0.1.74

On a disposable copy, use fictional people and a members-only venue. Leave
accounts disconnected and keep mail in a local sink. Keep the v0.1.74 source,
its matching assets and a tested backup. Both versions use rer 0.2.282 and
the same frozen dependencies.

1. In v0.1.74 save a post for a contributor and ask them to wait in a comment.
   They can still prepare it. Put a manual hold on that job and note its
   reason and review date. Save a second, ordinary post without a job.
2. Follow [the update steps](../OPERATIONS.md#update-a-local-installation).
   Before switching, settle waiting approvals, finish edits and close tabs.
   Pause agents and publishing, suspend jobs, drain writes, reconcile the
   queue and back up. Keep all earlier writers stopped. Use the normal
   migration runner. Migration `0779_stump_tone_reviews.sql` adds an empty
   table keyed by draft and revision. It leaves existing posts and jobs
   alone. Start v0.1.75 with its own assets. Check the first job's hold and
   prepare the second draft directly.
3. In Compose choose **Draft for a member** and tick **Hold for tone review**
   before saving a third post. The contributor can read it. Neither they nor
   an agent can put it in the queue. Have another editor request changes.
   Save a revision and check the earlier words and feedback. Request review
   again. Approval should still leave the queue empty for that post.
4. Restart. Release that revision in Compose and check again for no job.
   [Prepare the saved revision](agents.md#hand-off-a-saved-post) and match the
   item ID, revision and checked copy. A new save withdraws it. Check for
   delivery before skipping an unposted job with a reason.
5. On a separate ordinary post, open the venue form before an agent requests
   review. If the hold succeeds, the old form must fail. If preparation wins,
   the request must fail. Read both the draft and queue after a lost reply.

## Go back from v0.1.75 to v0.1.74

**Keep v0.1.74 away from live writes.** It cannot see the reviews and can put
a held post straight into the queue. The usual local restart on the previous
version is unsafe here. Pausing publishing alone leaves preparation available.

1. Stop people and agents from writing, close open tabs, suspend scheduled
   work and drain requests. Reconcile pending approvals, hand-offs and actual
   deliveries. Keep the latest store and [back it up](../OPERATIONS.md#back-up)
   with its matching v0.1.75 source. Do not drop the table, undo migration
   0779 or restore an old snapshot over later work.
2. While still on v0.1.75, use an authorized editor's view of
   `stump.drafts.revise list` across all pages. Check `tone_status` separately
   from `state`. Filtering for `held` misses reviews. Use `get` to record the
   ID, current revision and `tone_reviews` for each affected post privately,
   including pending requests, changes requested, stale reviews, approvals
   awaiting release and released revisions. Keep job IDs, checked revisions,
   other holds, reasons and review dates with that record.
3. Stop the app. For local inspection use signed v0.1.74 and its own assets
   only on an isolated copy with writes, jobs and outbound activity disabled.
   If you cannot guarantee isolation, leave it stopped and fix forward.
   For hosted Stump follow only [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery).
   Keep the older Worker isolated and read-only. Never run mixed writers.
4. Return to v0.1.75 or a fixed successor with matching assets before
   resuming writes. Reload clients. Compare the private record with the
   reviews, queue, current permissions and holds. Confirm that unreleased
   revisions still block preparation. If an older writer ran, check each
   job for delivery and any copies already taken before resolving it.
   Never replay old requests or infer release from an empty queue.

## Rehearse saved hand-offs from v0.1.73

Use disposable local builds and fictional members. Keep the stopped public
v0.1.73 build (commit `f1e8062918b97ecd511fd781323bffd944baa36e`) and a
tested backup. From the v0.1.74 checkout, run the following with the
path to the built earlier checkout.

```sh
node tests/stump/saved-handoff-return.mjs /path/to/built-public-0.1.73
node --test tests/stump/saved-handoff.test.mjs tests/stump/saved-handoff.browser.mjs tests/stump/growth-pack-handoff.browser.mjs
```

**Before.** Paste the words of a saved revision 2 in the old venue form.
It makes a second item at revision 1. Under a policy allowing routine
work, asking about money and blocking gated actions, the old agent door
blocks even preparation.

**After.** Select the original ID and current revision. Check the member,
handle, product, venue and attachments. Reopen from Compose, Draft plan,
the venue and the member’s queue. Expect one job on that ID, the same
draft history and a manual posting step. Keep earlier copies separate.
Check for actual delivery before resolving duplicates. Neither this
change nor a rollback can recall a file already copied to a device.

**Replay.** Pause agents during cutover and reconcile pending requests and
completed jobs. An old pending approval whose evidence changed is refused.
Prepare a fresh request for a reviewed revision. A completed retry still
uses its original classes under the current policy, so a prior gated
receipt can now be blocked. A changed job or withdrawn attachment can
also make the saved response unavailable. Read the job directly. A previously blocked
call has no completed receipt and may now execute. Never drain retries
blindly. Check the queue and the saved ID first. A request without
`expected_revision` can use whichever revision is current when called.

**Rollback.** There is no migration or policy change. Stop writers, agents
and scheduled work. Keep a copy of the v0.1.74 state, including new jobs
and reasons. Rehearse the earlier build offline on a copy. It cannot
enforce the new revision bindings. Keep affected hand-offs out of use
until reconciled. If restoring a backup, account for work since the backup
before resuming. The return test compares item and hand-off rows and both
histories across an isolated reverse and forward restart. It exercises no
live channels.

## Go back from v0.1.74 to v0.1.73

Both releases use the same store, settings and frozen dependencies with
rer 0.2.282. No migration is needed. v0.1.74 ties a hand-off of a saved
draft to the revision that was handed off. **On v0.1.73, keep hand-offs and
their drafts read-only.**

| On v0.1.73 | What it means |
| --- | --- |
| Someone saves a draft that has a hand-off. | The hand-off is not marked as withdrawn. |
| Someone skips a hand-off, or it expires or moves to another member. | Its draft is cancelled, including words saved after the hand-off. |
| An agent prepares a hand-off or a Show HN kit. | The request is gated again, and the gated rule in your policy applies. |
| The claim check runs again. | “8–13 minutes” passes against 13 minutes. |

Before switching in either direction, follow [Operations](../OPERATIONS.md).

1. Ask editors to finish open work in Compose and wait for **Saved**. Settle
   every waiting approval. If a reply is missing, read the draft, its
   hand-off and the queue first. Never replay an uncertain write.
2. Pause all editing, scheduling and publishing, by people and agents.
   Suspend jobs, drain pending writes and reconcile the queue.
3. Record each open hand-off with its ID, member, venue, draft ID and the
   revision it covers. Record drafts, comments and return reasons too. Back
   up, and keep the record with the private backup.
4. For a local return, stop the app and use signed v0.1.73 with its own
   assets on the same store. Do not rewind data. For a hosted installation,
   follow [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery).
   Keep the previous Worker isolated with its stores read-only until the
   fixed version returns. Always pair each Worker with its matching page
   files.
5. Return to v0.1.74 before editing or hand-offs resume. Reload every tab
   after each switch. Compare the drafts, revisions, hand-offs and queue
   with your record.

After any update from v0.1.73, a hand-off prepared there is still not tied
to a revision. If its draft was saved again, copy the newer words before you
skip it, then hand off the reviewed revision.

## Go back from v0.1.73 to v0.1.72

Both releases use the same store, settings and frozen dependencies with
rer 0.2.282. No migration is needed. v0.1.73 keeps each formal return reason
on a channel-linked draft with the revision the reviewer read. **On v0.1.72,
keep linked drafts read-only.**

| On v0.1.72 | What it means |
| --- | --- |
| Compose and `stump.drafts.revise` show no earlier reasons on a linked draft. | They are still in the store, under `options.draft_edits.return_reasons`. Leave that field alone. |
| A reason is written there, then the draft is edited and submitted again. | That reason is lost. v0.1.73 cannot bring it back. |
| Someone edits a picture on a linked draft, or schedules or publishes the post. | The reply to that authorized request can contain the saved reasons. Keep it out of shared logs and messages. |

Before switching in either direction, follow [Operations](../OPERATIONS.md).

1. Ask editors to finish open work in Compose, wait for **Saved** and reread
   the draft and its revision. If a reply is missing, read the saved draft,
   its history and its review first. Never replay an uncertain write.
2. Pause all editing, reviews, scheduling and publishing, by people and
   agents. Suspend jobs, drain pending writes and reconcile the queue.
3. Copy every return reason privately with its item ID, account and revision.
   For a master post, do this for each variant. Record accounts, draft IDs,
   revisions, current reviews and comment links. Back up, and keep the copies
   with the private backup.
4. For a local return, stop the app and use signed v0.1.72 with its own assets
   on the same store. Do not rewind data. For a hosted installation, follow
   [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery). Keep the
   previous Worker isolated with its stores read-only until the fixed version
   returns. Always pair each Worker with its matching page files.
5. Return to v0.1.73 before editing, review or posting resumes. Reload every
   tab after each switch. Compare the drafts, revisions, reasons and queue
   with your record.

After the return, a reason marked unavailable stays that way. Do not fill it
in from a comment, the wording or memory. Use your private copy to brief the
author. If the latest reason survived, v0.1.73 saves it when the draft is
submitted again. The current revision still needs its own sign-off.

## Go back from v0.1.72 to v0.1.71

Both releases use the same store, settings and frozen dependencies with
rer 0.2.282. No migration is needed. v0.1.72 removes cards that belong to an
earlier filter or page while Ideas loads the new one. **v0.1.71 leaves them on
screen,** also after a failed request, so someone can follow the wrong
campaign's directions.

| What Ideas says in v0.1.72 | What to do |
| --- | --- |
| Loading ideas… | Wait. Nothing is confirmed yet. |
| Checking matches… More ideas may appear. | The cards shown fit the filters. Wait for the count. |
| Showing all 3 matching ideas. | You have the full set for this view. |
| Showing ideas 1–24 of 60. | Read the other pages too. |
| No ideas match these filters. | Stump checked. The Board leaves out dropped ideas, so try List. |
| Couldn’t load ideas. | This is not an empty result. Choose **Retry**. |

On either version, read the whole card and its campaign before acting. A match
does not mean the idea is approved, and one in Shaping is still being worked
on. An agent reads the record with `stump.ideas.manage` `get` and acts on its
`idea_id`. If the record does not settle it, ask its owner.

On v0.1.71, compare the campaign on every card with your filter. Do not act on
a card that differs. If you see an error, reload the page and choose the
filter again.

Before switching in either direction, follow [Operations](../OPERATIONS.md).

1. Ask editors to finish open work in Ideas and Compose, including any drop
   reason. Unsaved words live only in the current tab. Copy them privately,
   save, then reread the saved idea, or the post and its revision. The
   [Compose guidance for v0.1.70](#go-back-from-v0170-to-v0169) still applies.
2. If a reply is missing, read the saved record and its history first. Leave
   an uncertain write unresolved until you can check it. Never replay it.
3. Close Ideas and Compose. Pause editing, reviews and publishing by people
   and agents. Suspend jobs, drain pending writes and reconcile the queue.
   Record accounts, idea IDs and revisions, draft IDs, revisions and comment
   links. Back up before switching.
4. For a local return, stop the app and use signed v0.1.71 with its own assets
   on the same store. Do not rewind data. For a hosted installation, follow
   [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery). Keep the
   previous Worker isolated with its stores read-only until the fixed version
   returns. Always pair each Worker with its matching page files.
5. Reload every tab after each switch. Old tabs keep running the old code.
   Compare the queue, accounts, ideas and drafts with the recorded state
   before resuming.

## Go back from v0.1.71 to v0.1.70

Both releases use the same store, settings and frozen dependencies with
rer 0.2.282. No migration is needed. v0.1.71 adds the product to each idea's
heading and accessible name. **v0.1.70 leaves it out,** so two ideas with the
same title read the same when someone moves between headings or cards.

On either version, read the whole card before editing, moving, dropping or
creating a draft from an idea. Ideas with the same title and product still
share a heading. Compare the owner, campaign, tags, notes, links and pictures.
An agent reads the record with `stump.ideas.manage` `get` and acts on its
`idea_id`. If the details do not settle it, ask its owner.
Never guess.

Before switching in either direction, follow [Operations](../OPERATIONS.md).

1. Ask editors to finish open work in Ideas and Compose. Unsaved words live
   only in the current tab. Copy them privately, save, then reread the saved
   idea, or the post and its revision. The
   [Compose guidance for v0.1.70](#go-back-from-v0170-to-v0169) still applies.
2. If a reply is missing, read the saved record and its history first. Leave
   an uncertain write unresolved until you can check it. Never replay it.
3. Close Ideas and Compose. Pause editing, reviews and publishing by people
   and agents. Suspend jobs, drain pending writes and reconcile the queue.
   Record accounts, idea IDs and revisions, draft IDs, revisions and comment
   links. Back up before switching.
4. For a local return, stop the app and use signed v0.1.70 with its own assets
   on the same store. Do not rewind data. For a hosted installation, follow
   [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery). Keep the
   previous Worker isolated with its stores read-only until the fixed version
   returns. Always pair each Worker with its matching page files.
5. Reload every tab after each switch. Old tabs keep running the old code.
   Compare the queue, accounts, ideas and drafts with the recorded state
   before resuming.

## Go back from v0.1.70 to v0.1.69

Both releases use the same store, settings and frozen dependencies with
rer 0.2.282. No migration is needed. **Keep editing paused on v0.1.69.**
Changing the product, saving alt text or removing a picture there can erase
an open note and leave the post locked. Words typed into a note while it
saves can also disappear when the earlier reply arrives.

Before switching in either direction, follow [Operations](../OPERATIONS.md).

1. Ask editors to copy unsaved notes and words privately. They live only in
   the current tab. Finish edits before leaving. For post text, move out of
   the field, wait for **Saved** and reread the revision. For a note, wait for
   the save and check the saved entry. Comments keep the same revision.
   Alternates and talking points make a new one.
2. If a reply is missing, read the saved notes and revision history first.
   On v0.1.70, use **Check latest revision**. If the note is there, **Cancel**
   closes the form without removing it. If the draft changed, compare both
   revisions before deciding whether the note still belongs. Leave an
   uncertain write unresolved until you can check it. Never replay it.
3. Close Compose. Pause editing, reviews and publishing by people and agents.
   Suspend jobs, drain pending writes and reconcile the queue. Record accounts,
   draft IDs, revisions and comment links. Back up before switching.
4. For a local return, stop the app and use signed v0.1.69 with its own assets
   on the same store. Do not rewind data. For a hosted installation, follow
   [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery). Keep the
   previous Worker isolated with its stores read-only until the fixed version
   returns. Always pair each Worker with its matching page files.
5. Reload every tab after each switch. Old tabs keep running the old code.
   Return to v0.1.70 or a later fix before resuming. Compare the queue,
   accounts and drafts with the recorded state. Reread the saved post,
   comments, alternates and talking points. Run Checks on the saved revision
   for the final counts and compare numbers with the original proof.

To repeat the [Compose notes](compose.md#leave-a-reason-for-the-next-editor)
journey, build v0.1.70 and stock v0.1.69
(`f8ee4299b2d50218771906d045be334900ac42b8`) separately. From v0.1.70, run
`node tests/stump/compose-return.mjs /path/to/built-0.1.69`. This separate
check uses disposable storage and fictional drafts. It reads a correction
and its replacement comment in both builds. Verify does not run this file.

## Go back from v0.1.69 to v0.1.68

Both releases open the same store. No migration, new binding or scheduled job
is required. **v0.1.68 brings back the lost edits.** Words typed just after a
save can disappear there. Prefer a fix on top of v0.1.69. Back up before
changing versions. Follow [Operations](../OPERATIONS.md) and its
[hosted recovery checks](../OPERATIONS.md#hosted-worker-recovery).

Before you switch in either direction:

1. Ask every editor to copy unsaved words somewhere private, move out of the
   field and wait for **Saved** and the next revision number. Reread the saved
   text, then close every Compose tab. Unsaved words exist only in their tab.
2. Pause publishing, all draft editing and all reviews, by people and agents.
   Suspend jobs and let pending writes finish. Record each draft's ID and
   revision, and save return reasons privately with their revisions. Back up.

To go back:

1. For local rollback, stop the app and return to the retained v0.1.68 source
   with rer 0.2.282 and the frozen lock. Keep the same data and settings. For
   hosted recovery, keep the previous Worker with its own matching assets,
   isolated and its stores read-only until the current version returns.
2. Reload every open tab. A page loaded from the other version keeps running
   its old code.
3. Every draft, revision, comment and saved reason stays in the store and opens
   on v0.1.68. Keep editing paused there.
4. Return to v0.1.69 or a later fix before editing resumes. Reload the tabs,
   compare the IDs and revisions with your notes and reread each draft. Run
   Checks on the saved revision for its final counts. Do not replay a save
   whose answer was lost.

## Go back from v0.1.68 to v0.1.67

Both releases open the same store. No migration, new binding or scheduled job
is required. Back up before changing versions. Follow [Operations](../OPERATIONS.md)
and its [hosted recovery checks](../OPERATIONS.md#hosted-worker-recovery).

1. Pause publishing, all draft editing and all reviews, by people and agents.
   Suspend jobs and let pending writes finish. Close open Compose pages. Record
   each draft's ID and revision. Save every return reason privately with the
   revision it was given for. Keep these notes with your private backup.
2. For local rollback, stop the app and return to the retained v0.1.67 source
   with rer 0.2.282 and the frozen lock. Keep the same data and settings. For
   hosted recovery, keep the previous Worker isolated and its stores read-only
   until the current version returns.
3. Every draft, revision, comment and saved reason stays in the store. Compose
   and `stump.drafts.revise` on v0.1.67 do not show the earlier reasons. They are
   kept under `options.draft_edits.return_reasons`. Leave that field as it is.
4. **Return to v0.1.68 before you edit or review.** Sending a returned draft for
   review on v0.1.67 overwrites its latest reason, and v0.1.68 cannot bring it
   back.
5. On return, compare the IDs, revisions and reasons with your notes and reopen
   each draft before editing resumes. A return without a reason stays that way.
   Do not fill it in from a comment or from the wording.

## Go back from v0.1.67 to v0.1.66

Both releases open the same store. No migration, new binding or scheduled job
is required. Back up before changing versions. Follow [Operations](../OPERATIONS.md)
and its [hosted recovery checks](../OPERATIONS.md#hosted-worker-recovery).

1. Pause publishing and all draft editing, by people and agents. Suspend jobs
   and let pending writes finish. Close open Compose pages. Record each draft's
   ID and revision, its chosen alternate, talking points and comments. Save the
   reason of any returned post privately with its revision.
2. For local rollback, stop the app and return to the retained v0.1.66 source
   with rer 0.2.282 and the frozen lock. Keep the same data and settings. For
   hosted recovery, keep the previous Worker isolated and its stores read-only
   until the current version returns.
3. Every draft, revision, alternate, talking point and comment stays in the
   store. Compose v0.1.66 does not show the new history. Its agent answers can
   include the stored notes under `options.draft_edits`. Leave that field as it
   is.
4. **Return to v0.1.67 before editorial work.** A revision saved or restored on
   v0.1.66 records no choice and no restore source. A plain text edit there
   keeps the earlier notes.
5. On return, compare the IDs and revisions and reopen each draft before
   editing resumes. Do not add a missing choice because the words match.

## Go back from v0.1.66 to v0.1.65

Both releases open the same store. No migration, new binding or scheduled job
is required. Back up before changing versions. Follow [Operations](../OPERATIONS.md)
and its [hosted recovery checks](../OPERATIONS.md#hosted-worker-recovery).

1. Pause publishing, finish or stop any sheet being saved, suspend jobs and let
   pending writes finish. Close open Compose pages. Record each planned draft's
   ID, revision, preferred date, chosen turn and note, and which drafts were
   discarded.
2. For local rollback, stop the app and return to the retained v0.1.65 source
   with rer 0.2.282 and the frozen lock. Keep the same data and settings. For
   hosted recovery, keep the previous Worker isolated and its stores read-only
   until the current version returns.
3. Every draft, choice, date and note stays. Read turns from the saved plan.
4. **Do not trust the sheet preview on v0.1.65.** A row whose draft was
   discarded, made ready or scheduled can look new there and take a turn in the
   forecast, which moves the suggested dates of other drafts. Saving that row
   is still refused. Leave such rows out, or wait until you return.
5. On return, compare the IDs and revisions and preview the original sheet
   again. Changes made to a plan on v0.1.65 are kept. Do not import the sheet
   under new references.

## Go back from v0.1.65 to v0.1.64

Both releases open the same store. No migration, new binding or scheduled job
is required. Back up before changing versions. Follow [Operations](../OPERATIONS.md)
and its [hosted recovery checks](../OPERATIONS.md#hosted-worker-recovery).

1. Pause publishing, stop new work, suspend jobs and let pending writes finish.
   Close open Compose pages. Record each planned draft's ID, revision, preferred
   date, chosen turn and note from **Compose, Draft plan**.
2. For local rollback, stop the app and return to the retained v0.1.64 source
   with rer 0.2.282 and the frozen lock. Keep the same data and settings. For
   hosted recovery, keep the previous Worker isolated and its stores read-only
   until the current version returns.
3. v0.1.64 has no **Draft plan** page. It keeps every plan inside its draft and
   still lists the draft in Compose. Nothing was scheduled by a plan, so no
   publishing time changes.
4. **Do not edit planned drafts on v0.1.64.** An edit keeps the old plan but not
   its check, so an earlier choice stops counting on return. Do not change the
   rules of a venue that has planned drafts: v0.1.64 can put a draft for a
   promotion thread on hold. Do not enter a planned row by hand either, because
   that version saves a second draft.
5. On return, compare the IDs and revisions. If nothing was edited, the choices,
   dates and notes are the same. For a draft marked **Review**, use **Edit plan**,
   then **Save and recheck**, and choose its turn again. A draft that was put on
   hold is missing from the plan. Open it in Compose and save it once, then
   recheck it in the plan. Discard a copy only after comparing it with the
   planned draft. Do not import the sheet again under new references.

## Go back from v0.1.64 to v0.1.63

Both releases open the same store. No migration, new binding or scheduled job
is required. Back up before changing versions. Follow [Operations](../OPERATIONS.md)
and its [hosted recovery checks](../OPERATIONS.md#hosted-worker-recovery).

1. Pause publishing, stop new work, suspend jobs and let pending writes finish.
   Record open hand-offs, their targets and the receipt IDs in the ledger.
2. For local rollback, stop the app and return to the retained v0.1.63 source
   with rer 0.2.282 and the frozen lock. Keep the same data and settings. For
   hosted recovery, keep the previous Worker isolated and its stores read-only
   until the current version returns.
3. Compare each saved link and receipt ID with the ledger. The old version can
   accept the comment being answered or credit one reply to two briefs. Defer
   new Reddit receipts until you return to v0.1.64. Never replay a post or
   discard evidence to change the counts. On v0.1.63, a corrected ledger entry
   can also rank on another post's imported figures. Compare the original URL
   and network ID with the current ones before using an older ranking.
4. On return, verify the same records, the posting queue and current permissions
   before resuming authorized work. Neither release rewrites earlier receipts.

## Go back from v0.1.63 to v0.1.62

v0.1.63 adds no migration, binding, secret or scheduled job, and starting either
release changes no record. Both open the same store.

1. Settle the requests that wait under Approvals to import or release posts, put
   them back, take one down, read figures or the X inbox, set sign-off or the
   link rules, or invite somebody. They say more on v0.1.63, so a yes on the
   other release can end the request and change nothing. Ask for them again on
   the release that serves. Every other request still counts.
2. Pause publishing and let posts in progress settle.
3. Serve v0.1.62 and look at the calendar and the accounts. Posts that went back
   or were released on v0.1.63 keep their times and go out. v0.1.62 holds
   the imported posts an agent released if the link tags were switched on or
   off after that, on either release: schedule those again.
4. An import that is half done goes on with the same plan.
5. Resume publishing. Put the other held posts back 20 at a time.
6. Before you press **Sign in** beside an X or LinkedIn account, look at the
   network which profile is signed in. v0.1.62 takes whichever it finds, and that
   one then holds the planned posts.

An invitation whose link ran out sends no new mail on v0.1.62: cancel it first,
then invite the person again.

## Go back from v0.1.62 to v0.1.61

v0.1.62 adds no migration, binding, secret or scheduled job, and starting either
release changes no record. Both open the same store. On v0.1.61 the fault comes
back: a lasting yes that was taken back can stand again when an earlier approval
finishes late. So the owner prepares first:

1. Under **Settings, Agents**, set **Sending outside the company** to **Ask
   first**, or change it in the Business where that manages the policy. **Allow**
   sends without asking. Look for a narrower rule that lets one agent send: it
   wins over the general answer.
2. Take back each lasting yes under **Goes out without asking you** that should
   not stand.
3. Wait until no answered request still reads **Approved. The action is
   running**. If one says the action may have taken effect, do not approve or send
   it again: look at the ledger and the network.
4. Pause publishing and let posts in progress settle.
5. Serve v0.1.61. Read **Goes out without asking you** again, and the calendar.
   Posts a person approved, and held posts put back on a yes of their own, keep
   their times. Look for duplicates and discard what is already up.
6. Resume publishing. Stay on **Ask first**, and answer with **Yes to this one
   only**.

Requests that wait, keys, the queue and Pause go on unchanged, both ways. Under
**Ask first** a post that an agent scheduled without a yes of its own is held at
its time: give it a time yourself, or have the agent ask again.

## Go back from v0.1.61 to v0.1.60

v0.1.61 adds no migration, binding, secret or scheduled job, and starting either
release changes no record. Both open the same store.

1. Settle the requests that wait under Approvals. v0.1.60 does not know
   `put_back`: a yes to one there ends the request and puts nothing back. A
   request to apply an import names more on v0.1.61, so ask for it again on the
   release that serves.
2. Pause publishing and let posts in progress settle.
3. Serve v0.1.60 and look at the calendar. Posts that went back on v0.1.61 keep
   their times and go out.
4. Compare the posts that are still held with the account at the network, and
   discard what is already up. v0.1.60 does not look for posts put up by hand.
5. Resume publishing. Put back the others one at a time, with
   `stump.items.schedule` `resume` or in Compose.

To rehearse both ways on disposable storage, build this checkout and v0.1.60,
then run `node tests/stump/put-back-return.mjs /path/to/built-v0.1.60`. It takes
three posts held for an ended sign-in through the update, back and forward again
with a request to put them back still open, and counts what the network was sent.

## Go back from v0.1.60 to v0.1.59

v0.1.60 adds no migration, binding, secret or scheduled job, and changes no
record. Both releases open the same store.

1. Pause publishing and let posts in progress settle.
2. Serve v0.1.59, look at the calendar and resume publishing.

Keys, waiting requests, the queue and what was told go on unchanged, both ways.

To rehearse both ways on disposable storage, build this checkout and v0.1.59,
then run `node tests/stump/site-return.mjs /path/to/built-v0.1.59`. It takes a
key, a stopped key, a scheduled post, a queue, waiting requests, Pause and a
mail already sent through the update, back and forward again, and counts what the
network and the owner's mailbox were sent.

## Go back from v0.1.59 to v0.1.58

v0.1.59 adds three migrations and no binding, secret or scheduled job:
`0776_business_open.sql`, `0777_stump_inbox_waiting.sql` and
`0778_stump_notices.sql`. They only add tables and an index, so v0.1.58 opens the
same store. Leave them applied.

1. Pause publishing and let posts in progress settle.
2. Stop the keys at `/agents/keys`, or leave them. v0.1.58 opens nothing for a
   key and holds a post one scheduled.
3. Answer or decline what waits. A queue request made on v0.1.59 names the
   account's slots, so v0.1.58 refuses the yes and it is asked again.
4. Serve v0.1.58, look at the calendar and resume publishing. Give a held post
   its time yourself.
5. Look at **Today** each day. v0.1.58 mails nobody when a post fails.

When v0.1.59 serves again, a key that was not stopped works until its end date.
What was told is not told again, and what failed meanwhile is told once, as far
back as three days.

To rehearse both ways on disposable storage, build this checkout and v0.1.58,
then run `node tests/stump/own-keys-return.mjs /path/to/built-v0.1.58`. It takes
people, roles, a waiting yes, a scheduled post, a queue, a key and a paired
Business through the update, back and forward again, and counts what the network
and the owner's mailbox were sent.

## Go back from v0.1.58 to v0.1.57

v0.1.58 adds no migration, binding, secret or scheduled job. Both releases open
the same store, and posts keep their times both ways. v0.1.57 does not read a
posts file, so finish or park a move from another tool first:

1. Pause publishing and let posts in progress settle.
2. Look for drafts that came with a posts file and still show the import hold.
   v0.1.57 does not hold them. Once the owner has recorded that the old tool no
   longer has them, release them. Otherwise discard them. Queued posts from the
   file stay held there.
3. Keep any erasure list v0.1.58 saved. v0.1.57 refuses it. Apply it after the
   return, or to a restored copy that runs v0.1.58.
4. Serve v0.1.57, look at the calendar and resume publishing.

Do not send the posts file again until v0.1.58 serves. Then send the whole file
with the same IDs: the move goes on where it stood. A discarded draft stays
discarded. Posts in the same words that were planned further apart than the
window keep their times in v0.1.57.

To rehearse both ways on disposable storage, build this checkout and v0.1.57,
then run `node tests/stump/move-return.mjs /path/to/built-v0.1.57`. It takes
queued posts, waiting approvals and a half-finished move through the update,
back and forward again, and counts what each network was sent.

## Add and reverse the owner's own agent keys

Migration `0776_business_open.sql` adds the table that lets a paired Business's
Open sign the owner in once. Migration `0777_stump_inbox_waiting.sql` adds an
index on the inbox. Neither changes a row, and no binding, secret or scheduled
job is added. The keys use `agent_door_installer_grants`, which exists since
`0763_agent_installer_grants.sql`. Keys and Open records stay out of an
archive: after a restore, make new keys.

Nobody signs in again on an installation without a Business. In a paired
installation the owner signs in once more, with a mail link, a provider or Open
in the Business, before deciding a request. Before making a key, an owner whom
mail reaches opens a link that `/agents/keys` mails them. People, roles,
credentials, waiting requests and Business grants stay as they are.

To return to v0.1.58, stop the keys at `/agents/keys` or leave them. That build
opens nothing for a key, refuses a yes to what one asked for, and holds a post
one scheduled: put a held post back on its time yourself. Everything else goes
on, on the same store. Leave both migrations applied. When this version runs
again, a key that was not stopped works again until its end date.

## Add and reverse the mail about posts that need someone

Migration `0778_stump_notices.sql` adds two tables and changes none: what each
person was told, as ids and times, and whether they want the mail. Apply it
before serving the new Worker. It uses the installation's own mail settings; no
binding, secret or scheduled job is added. On its first run the new Worker mails
what is still open from the last three days, and every account that must be
connected again while posts wait on it.

An older build ignores both and sends no such mail. Keep the tables and the
migration record: after the return, nothing already told is told again.

## Add and reverse Facebook and Instagram

Migration `0775_stump_meta.sql` adds four tables and changes none: the Meta app
keys, whose sign-in opened which account, the Instagram post in progress and
the deletion requests Meta sent. Apply it before serving the new Worker. No
binding, secret or scheduled job is added. Nothing goes to Meta until an owner
or admin saves the app keys and signs in. The app keys and the sign-in records
stay out of an archive: after a restore, enter the keys and connect again.

An older build does not know these accounts. Before returning to one:

1. Pause publishing and let posts in progress settle.
2. Disconnect every Facebook and Instagram account in **Settings › Accounts**.
   This returns their queued posts to draft and drops Stump's access.
3. At Meta, remove the Deauthorize callback and Data deletion request URLs or
   take the app offline. An older build does not answer them. Answer a deletion
   request by hand until the newer build serves again.
4. Keep the four tables and the migration record. Posts already on the networks
   and their ledger entries stay.

v0.1.56 opens such a store and sends nothing to Meta. If an account was left
connected, a post that comes due there is held as `no_publisher` and stays held
after the return, until someone gives it a new time. Accounts disconnected
first come back under the same record when they are connected again.

To rehearse both ways on disposable storage, build this checkout and v0.1.56,
then run `node tests/stump/meta-return.mjs /path/to/built-v0.1.56`. It takes
scheduled posts and waiting approvals through the update, back and forward
again, and counts what each network was sent. Meta is a stand-in there and in
every other test: none of this was run against the real Meta.

## Rehearse receipt recovery at the daily limit

The change from v0.1.45 uses rer 0.2.266 and public Base
`80829a2f4d68ccba6623b5d30b3c95d7f5189f0e`. Keep the package pin,
frozen lock, recorded copies and built Worker together. The two local
adaptations take the .265 to .266 changes together. In `pipeline.ts` only
a completed mutation with matching claim and audit ID supplies replay
evidence. Mixed tools still use `readsFor` and recheck native visibility.
In `audit.ts` the verified decision ID (execution ID for an approval)
is excluded only in the daily entries query before exact millionths are
summed. Check the retry audit against other usage plus the original facts.
All charges remain in the ledger. No migration is required.

For a synthetic rehearsal build the signed v0.1.45 checkout at
`0c884f3e0fa280983fb57ca19dc1d5a1e47ba4af` with its own frozen
0.2.264 install. From the built candidate run
`STUMP_CAP_BASE=/absolute/path/to/built-v0.1.45 node --test tests/stump/money.test.mjs`.
The completed approval test switches builds on the same disposable stores,
compares D1 directly under isolation and collects the same receipt on return.

For reversal follow [hosted recovery](../OPERATIONS.md#hosted-worker-recovery).
Keep affected reads private even under Stop. Block ingress, agent calls, retries, approvals, jobs and all writers outside
the Worker. Pause and drain before switching. Keep the old build isolated
and the stores read-only. It can refuse a valid retry at the limit.
Preserve 0768–0771, claims, denials, audit, approvals, usage and observations.
Return under isolation, reconcile the evidence and confirm current authority
before an authorized resume. Never reissue an effect to test recovery.

## Rehearse delegated answer review after #986

Reviewed 2026-12-21T09:30:33Z on Stump 0.1.47 with #986 (`acb7b838`).
This ports the review change from `47a221303784984d5121c45e8db29fec9c6c0aa5`
relative to `02dc9e437168de6b9525d7bc6b18c3c91969c815`. Keep rer 0.2.266,
all 15 door adaptations and the public history through 0771. Follow
[hosted recovery](../OPERATIONS.md#hosted-worker-recovery). Isolate ingress,
pause publishing, stop jobs, drain writers and record the source, migration
ledger and tested backup. Apply 0772 once. It adds
nullable agent and consent fields to the decision log. Existing signed-in
reviews keep their original evidence.

Build the retained 0.1.47 release at `18e0c4953aaf532b44dc719389a40556daa6f2d1`
and this checkout separately with frozen installs. Apply matching signed
Business settings before policy as described above. A mismatch
makes a delegated review stale even for a signed-in hand-off. Retiring an
approval’s original grant blocks a pending withdrawal. Check history again
with current authority before taking further action.

From this checkout run `node tests/stump/community-return.mjs /path/to/built-47`
on synthetic data. Verify the old hold, independent decision, manual hand-off,
withdrawal and retained history. For reversal, block ingress, agent calls,
outbound traffic, retries, jobs and writers outside the Worker. Keep the
retained build isolated and the stores read-only through the return. It lacks
delegated review and exact policy input checks. Retain 0772, Pause, Stop, revocations,
approvals, original receipts and all queues. Compare records and recheck
authority, rules, decisions and hand-offs before authorized resumption. Never
replay an effect. Fix forward on any difference.

## Rehearse the v0.1.45 answer review

Keep rer 0.2.264 paired with the public source. Follow hosted recovery in
OPERATIONS.md. Isolate ingress outside the Worker, including under Business
Stop. Pause all publishing, suspend jobs, block agent traffic, decisions and
retries, drain writers and reconcile outstanding effects. Record the source,
bindings, receipts, migration ledger and a tested private backup. Verify the
public history through 0770. Keep private preview histories separate. Stop on
a collision or unknown history.

Apply 0771 once before starting the new Worker. The decision log starts empty.
Previous drafts keep their holds. Existing hand-offs have no answer review.
On disposable synthetic stores, build the public .44 parent and .45 separately
with the frozen install. From .45 run
`node tests/stump/community-return.mjs /path/to/built-parent` and
`node --test tests/stump/community-answer.test.mjs`. Check the original hold,
signed-in decision, gated hand-off, withdrawal and audit.

For supported reversal keep .44 isolated and read-only with the same stores,
including 0771. It cannot interpret answer decisions. Keep all traffic and
jobs stopped through the return to .45. Preserve Pause, Stop, access losses,
withdrawals, queues, receipts, review history, erasures and ledgers. Never
rewind schema or replay effects. On return compare retained records, verify
the member and rules, recheck each answer and hand-off, and reconcile approvals
and evidence before any authorized resume. Fix forward if anything differs.

## Rehearse the v0.1.43 door update

Use only the public v0.1.42 history through 0767. Compare applied migration
names and bytes first. Stop on a fork, a collision or an unexpected column.
Keep the same installation and stores. Build with the frozen lock and rer
0.2.264 from Base rer-v0.2.264 at
`2297f470fe0466a95f1bf9e40d0a97bddb472580`. The npm tarball SHA-256 is
`8aa75bfa0334b3b76bca250a9b06c95d34ef16ef108a04174d82cb4984e738da`.
Update the installed verifier, Worker door, access revocation handler,
Stump adapters and deployment spec together.

1. Follow [hosted recovery](../OPERATIONS.md#hosted-worker-recovery) and
   the engagement precautions below. Close ingress outside the Worker.
   Block agents, retries, approval and review decisions, embedded calls,
   jobs, queues and other writers. Set global publishing Pause. Drain old
   Workers, including in-flight approvals and provider requests. Preserve
   delivered withdrawals and apply outstanding denials before reopening.
2. Reconcile each operation and claim against native rows, audit, usage,
   external receipts and delivery evidence. Record unresolved work and
   keep it stopped. Preserve settings, migrations, erasures, revocations,
   marks, bindings, keys, cursors and a tested private backup. Never treat
   a refusal, timeout or missing reply as proof that nothing happened.
   Complete the money reconciliation below before admitting any paid work.
3. Confirm 0763 installer grants and 0764 revocations are present.
   Base 0050 concerns Business Open, outside these copies. Check
   `PRAGMA table_info(agent_door_reviews)` for the absence of version.
   Apply 0768 (Base 0051) once, then 0769 (0052 including Business Stop),
   then 0770 to discard sealed inputs on terminal decisions. Existing
   marks start at version zero. Discard old snapshots. Unbound Business
   holds close as `approval_unbound`. Treat drained executions without
   results as uncertain. Never backfill authority, reset claims, reopen
   holds or replay effects.
4. Check the owner view, audit, original receipts, access denials and
   engagement history. Keep old local credentials at their previous
   scope. Check the signed policy and reconcile again before an authorized
   resume. For a disposable rehearsal with both builds, run
   `node tests/stump/door-return.mjs /path/to/built-v0.1.42`.

For supported recovery, drain again. Keep v0.1.42 isolated and read-only
on retained stores. Enforce isolation outside its door even under Business
Stop and global Pause. Old code can disclose report values, ignore saved
authority and write unversioned marks. Allow no agent or approval traffic,
including local tokens, reads or retries. Keep all jobs suspended through
the return to v0.1.43. Never rewind schema or restore over newer denials
or erasures. If either version is incompatible or evidence is incomplete,
keep admission closed and correct forward.

### Reconcile money before opening the door

Use the original, dated company price table and approved policy revision.
For each operation, match provider resource IDs, read counts, tier and
receipts to the native ledger and observations. Compare the operation,
decision and execution IDs, approval summary and facts, reservation,
review, audit evidence and original receipt. A poll reserves its maximum.
The separate network record counts only the resources read. A pending
decision has no usage yet. A refusal before an effect releases just that
reservation. Preserve uncertain outcomes for investigation.

The policy, approvals and usage record major USD. The network ledger's
`usd_micro` and engagement `charge_micro` are integer millionths. For
example, an authoritative USD 0.005 read has 5,000 millionths. Check
each row before adding. Reconcile by UTC day, matching currency, seed,
specialist, agent, class, counterparty and direction for each rule.
Keep the original currency spelling and compare codes ignoring case.

A number alone cannot tell you whether an old writer stored cents, dollars
or a rounded estimate. Isolate every affected operation, pending decision
and shared limit outside the Worker. Preserve the original bytes and all
withdrawals. Require authoritative records for the unit, price and outcome.
Never multiply or divide historical rows in place, infer missing digits,
backfill receipts or replay a request to find out what happened. Keep
unresolved work stopped. Document discrepancies and seek owner review for
a forward correction and fresh policy before resuming.

### Rehearse a pin reversal

The unreleased reconciliation parent used rer 0.2.262. A matched 0.2.263
rehearsal uses its own frozen importer, installed CLI, recorded door and
revocation copies, adapters and built Worker. Never swap just the CLI.
That verifier expects integer measures. Before switching, stop ingress,
agents, decisions, retries, scheduled work and every other writer outside
the Worker. Set global Pause, drain in-flight work and isolate all fractional
work, including pending holds and daily usage. Follow hosted recovery
requirements before any real reversal. Keep the same stores read-only,
check preserved evidence directly and serve no fractional operations on
0.2.263. Return to the matched 0.2.264 build under isolation. Confirm
withdrawals still deny access and reconcile usage, receipts and effects
again before authorized resume. Never replay an effect or undo 0768–0770.

For a disposable check set `STUMP_PRECISION_BASE` to the absolute path of
the built 0.2.263 rehearsal checkout. Run
`node --test tests/stump/money.test.mjs tests/stump/x-charge.test.mjs`
and `node node_modules/@runeditrun/rer/cli/agent-door.mjs .` from the
built candidate. Use synthetic fixtures only.

## Rehearse engagement in v0.1.42

Save the pinned v0.1.41 build at `8823fceb34e2596359364a711ff483a6a4240e4d`.
Point `STUMP_V41` to its absolute directory containing `dist`. With Node
22.20.0 and pnpm 10.12.4, run `pnpm install --frozen-lockfile`, `pnpm run build`
and `node --test --test-concurrency=2 tests/stump/engagement*.test.mjs`.
The built Workers use disposable D1 stores and synthetic network responses.
The reversal exercise opens the previous build when that variable is set.
Check both histories, global Pause, the ledger, the agent audit and same-key
receipts on return. No network read should repeat. The older build has no
engagement tool. This exercise cannot prove live access, billing or hosted recovery.

Before upgrading, follow [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery)
and [the release instructions](../RELEASE.json). Stop scheduled jobs, decisions,
agents and writers. Apply global Pause and verify it. Let in-flight operations
settle and reconcile pending reads against audit and provider records. Preserve
a private backup, D1 bookmark, release receipts and bindings. Apply additive
migration `0767_stump_post_engagement.sql` before serving the candidate.
Check the full migration name and digest against the deployment spec.
If a fork already used 0767 for different SQL, stop adoption there and
reconcile the two histories on an isolated copy before proceeding.
Never replace or renumber an applied migration. Older local credentials
retain their previous tools. No OAuth changes or historical backfill are required.

To stop collecting, stop issuing `collect`. For supported reversal keep
v0.1.41 read-only with Pause and job suspension in force. Keep the same
stores including 0767, sealed settings, grants, withdrawals, retired tokens'
enforcement, receipts, queues, decisions and audit. Do not drop tables or
replay effects. Return to v0.1.42 on those stores. Discard old selections.
Recheck authority, Pause, attempts and dated observations by original ID
before authorized resume. Defer reversal when recovery proof is incomplete.

## Rehearse compact findings in v0.1.41

Retain a separate build of v0.1.40 at `d7b0700eb688006d0f72f4cfd2c85f0d9234acb5`.
Set `STUMP_V40` to its absolute directory containing `dist`. Build the candidate and run
`node --test --test-concurrency=2 tests/stump/watches.test.mjs tests/stump/agent-grants.test.mjs tests/stump/brand24.test.mjs`.
The local Worker tests compare [both doors](agents.md#page-through-a-watch) on the same synthetic stories.
A separate test keeps global Pause and Business Stop in place, reads the retained rows
on the parent, checks that it refuses the new calls, then returns to the candidate
and checks the rows, Pause and denied access again.

To undo the reader choice, omit `view` and use a small limit. For hosted recovery
follow [OPERATIONS.md](../OPERATIONS.md#hosted-worker-recovery) and [RELEASE.json](../RELEASE.json).
Keep v0.1.40 read-only during supported recovery. It rejects view and does not know get. Discard pages and offsets on every switch. Keep global Pause and jobs suspended through return to v0.1.41 on the same stores. Recheck authority, alert bindings and receipts before authorized resume.
Keep writes, agents, decisions, polling and replay stopped. Preserve bindings, keys,
grants, withdrawals, enforcement, queues, histories, ledgers and public migrations through 0766.
Never replay an effect to test recovery.

## Rehearse watch reads in v0.1.40

Build v0.1.39 at `08f86cf5326da05115e2025b92d60efe14cf7d6d` separately.
Set `STUMP_V39` to its absolute checkout path and retain `STUMP_V38` as
described below. Build the candidate, then run
`node --test tests/stump/agent-grants.test.mjs tests/stump/watches.test.mjs tests/stump/brand24.test.mjs`.
The local drill checks the same synthetic finding rows, global Pause and
Business Stop after switching back. Verify [watch pages](agents.md#page-through-a-watch)
and [campaign reads](agents.md#check-a-comparison-across-pages) from the beginning.

For hosted recovery follow OPERATIONS.md. Keep v0.1.39 read-only during supported recovery. It rejects ranked offset, omits next_offset and can hide eligible findings behind blocked authors. Discard offsets and campaign comparisons on every switch. Keep global Pause and jobs suspended through return to v0.1.40 on the same stores. Recheck authority, alert bindings and receipts before authorized resume.
Keep polling, replay, decisions, agent traffic and writes stopped. Preserve
bindings, queues, approvals, histories and all public migrations through 0766.
Never dismiss findings or remove blocks to reach a later page.

## Rehearse campaign reads in v0.1.39

Build the public v0.1.38 parent separately at `652eaa4d8d0f42e7c4df0a013949271e3ae1db02`.
Set `STUMP_V38` to the absolute directory containing its `dist`. Build the
candidate and run `node --test tests/stump/agent-grants.test.mjs tests/stump/ledger-attribution.test.mjs tests/stump/reports.test.mjs`.
The campaign drill retains synthetic D1, bindings, ledger and item history,
global Pause and Business Stop while switching to the parent and back.
Confirm the older response lacks `selection_id` and refuses `continuation`.
Discard unfinished comparisons on either switch. Start a [checked read](agents.md#check-a-comparison-across-pages)
from zero after returning.

For hosted recovery follow [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery)
and [RELEASE.json](../RELEASE.json). Keep public history through 0766.
Stop jobs, polling, replay, agents, decisions and writes. Pause scope all,
verify state, reconcile every outstanding receipt and defer on uncertainty.
Preserve the backup, bookmark, stores, bindings, keys, grants, revocations,
queues, histories and ledgers. Keep v0.1.38 read-only and Pause in force
through return to v0.1.39. Recheck scope, Stop, authority, destinations and
receipts before authorized resume. Never replay effects to rebuild state.

## Check watch authority in v0.1.38

Keep public migrations through 0766. This update adds no migration. Never
mix private preview migrations into the public store. Inventory each saved
channel through [Check watch alerts](./agents.md#check-watch-alerts).
The status is a snapshot of the original destination authority. Changes
to a sponsor, role, membership, credential, consent, policy or signed
expiry can block it. A poll's actor is checked separately. Queueing and
claiming both check live authority. A previously queued attempt can still
be rejected. Missing, stale, muted and paused periods generate no catch-up.
Authority says nothing about receiver health. The existing burst limits,
uncertain attempts and lack of email and digests still apply.

### Local policy saves

Local policy starts unset. The owner must explicitly save a complete policy
with `PUT /agents/api/policy`. Check its revision against
`GET /agents/api/state` and read each channel again. After validation and
retirement of person references, an equivalent save keeps the stored bytes
and revision. Object field order and formatting do not matter. Array order,
rule IDs and optional fields do. A change and restoration advance twice.

On v0.1.37 even an unchanged save could invalidate an agent destination
while `requires_confirmation` stayed false. Upgrading does not rebind it.
Review any stale or inherited channel privately and re-enter only its
approved address for future findings. A repeat save cannot repair it.
Never rewrite actors or infer authority by matching policy text across
revisions. Business policy remains signed. Keep sequence, revision, expiry,
Pause, Stop, consent and revocation checks in force.

Stump ports only the [Base localPolicy change](https://github.com/runeditrun/base/blob/44a2dfb6293f34d0f729cc4fbdaff60f4b29ded7/modules/agent-door/policy-store.ts)
relative to `ccc54ede98b7e8d3fdd5c6f75d9ca57a6e7d08fb`. The comparison
uses JSON null for an unset policy so even an explicit first save matching
Base’s default creates revision 1. The recorded adaptation baseline and
the rest of the agent door stay in place.

### Rehearse reversal and return

Build v0.1.37 separately and set `STUMP_V37` to its absolute build root
(containing `dist`). After building the candidate, run
`node --test tests/stump/watch-delivery.test.mjs tests/stump/agent-grants.test.mjs tests/stump/watches.test.mjs`.
The reversal journey opens the older Worker read-only on the same synthetic
D1 and bindings, checks Pause and retained evidence, then returns to the
candidate before resuming. The separate `STUMP_V36` burst drill still
targets v0.1.36.

Before upgrade or reversal follow [Hosted Worker recovery](../OPERATIONS.md#hosted-worker-recovery)
and [RELEASE.json](../RELEASE.json). Stop jobs, polls, replay, writes,
agent traffic and decisions. Pause publishing with `stump.calendar.pause`
using `pause`, scope `all`, then verify `all` in `state`. Pause alone
does not stop jobs. Drain in-flight work. Reconcile receipts across every
history page by event ID, channel, finding, time and destination. Defer
reversal on any unknown outcome. Take a private backup and D1 bookmark.
Preserve bindings, installation key, sealed settings, message bytes,
attempts, cursors, queues, grants, withdrawals, revocations, approvals
and all ledgers.

Keep v0.1.37 read-only. Its status misses stale authority and it can
queue rejected deliveries. Its older error views may include a private
address echoed by a receiver. Limit access to trusted recovery staff and
keep those records private. Do not save policy on the older Worker.
Keep Pause and jobs suspended through the
return to v0.1.38 on the same stores. Recheck scope, history, original
IDs and receipts. Never replay effects to reconstruct missing work.
Once reconciled, resume scope all with approval. Verify `will_post` and
`held_overdue`, review current authority, and confirm only approved
addresses for future findings before restoring authorized jobs.

## Update watch delivery to v0.1.37

Keep the public schema through 0766. Do not apply private preview migrations.
The Worker saves each batch of up to 16 findings and its channel records
in one D1 transaction before advancing the cursor. Preserve alert settings,
sealed destinations, the installation key, event IDs, messages, dispatch
identities and attempt records. Preserve inherited destinations sealed.
Without the original actor, the scheduler cannot authorize them. An owner
or admin must re-enter each approved address for future findings. Old
pending and retry rows stay historical, even when overdue.
See [Check watch alerts](./agents.md#check-watch-alerts) for limits.

Build v0.1.36 separately. Set `STUMP_V36` to its absolute checkout directory
when running `node --test tests/stump/watch-delivery.test.mjs tests/stump/agent-grants.test.mjs`
after the candidate build. The burst test opens the earlier Worker on
the same synthetic storage, reads the watch, compares the saved rows and
returns to the candidate before draining. Keep discovery and the two
decision queues under their separate checks above.

Before reversal, stop jobs, polls, writes, approval and agent traffic.
Pause publishing globally with `stump.calendar.pause` (action `pause`,
scope `all`), then verify `all` in `state`. Wait for in-flight work to
settle. Pause alone does not stop the scheduler. Match each attempt by
event ID, channel, original finding, destination and time to its receipt and defer
reversal if any outcome is unclear. Retain all stores, ledgers, settings,
grants, revocations and cursors. Back up privately and record the D1 bookmark.
Keep v0.1.36 read-only with scheduling disabled. It can truncate bursts
and send pending alerts without the new checks. Keep Pause and the job suspension
through the return to v0.1.37. Check `state`, authority and every page of
alert history. Confirm the original bodies, IDs, attempts, times and
receiver outcomes. Do not send to resolve uncertainty. Once reconciled,
resume scope all, check `will_post` and `held_overdue`, then restore
authorized jobs. Monitor pending and due records as they drain. Never replay
effects to rebuild a queue. Follow the [hosted recovery procedure](../OPERATIONS.md#hosted-worker-recovery)
and [release requirements](../RELEASE.json).
