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

Before migration 0766, stop publishing and take a private backup with the
matching Worker revision. Rehearse on a disposable copy. The migration adds
nullable columns and indexes. Old drafts and approved work retain their
original tags. Compare a pending approval’s summary, its revision and the
original ledger text before resuming.

For a local check before new work, keep the added columns and inspect the
old Worker with writes and scheduled jobs stopped. It cannot interpret new
labels or detect reused links correctly. For a full reversal before any
writes, restore the matching pre-change backup and code together. If work
has continued, preserve the newer records and fix forward with a
label-aware Worker. Reconcile provider receipts and pending approvals
before resuming. Never replay publication to reconstruct the ledger.
Follow [hosted recovery](../OPERATIONS.md#hosted-worker-recovery) for a hosted installation.

## Update the agent queues

Checked locally on 2026-12-20 at 10:18 UTC. This unreleased change starts
at Stump `c14f80b510bee2fac6c83885dae540e2cffdcc7b`. A comparison from
v0.1.33 also includes creative labels, Buffer clearance and partial thread
cancellation. Keep those changes and their data when undoing pagination.

The recorded agent door moves from Base `95f0b7ac` to
`270c0a32603162ce6a0ac1c945230a0d3fe2e419`. Take #965's `queue.ts`,
`approvals.ts`, `reviews.ts` and `pages.ts` together with #964's
`transport.ts`, `principal.ts` and `pipeline.ts`. Keep Stump's sealed
arguments, native input checks, read handling and visibility filters.
The CLI pin stays at 0.2.223. There are no new dependencies, grants, policy
defaults or migrations. Discovery now filters by scope. Any separate native
`currentScopes` adapter belongs in the Stump door configuration. When
integrating it, retain the latest recorded door and reconcile the shared pipeline,
copy record, discovery assertions and edition lock.

After building, run `node --test tests/stump/agent-queues.test.mjs` with
Chromium available. The journey uses disposable local storage. Previously
400 newer rows for other people hid both Older links, only reviews returned
a continuation, and the dashboard redirect lost both cursors. Expect two
empty windows in each queue, then exactly the authorized work. Check the
[decision steps](./agents.md#find-an-older-decision) after a Worker restart,
including a changed policy and Business Stop. Each read uses current data.
Restart from Newest to see arrivals or newly visible work above a cursor.

For local undo, stop the Worker and preserve a backup. Return the door,
Stump routes and readers, copy record and source lock together to the
pre-change revision. Remove both dashboard cursors and restart with the
same storage. Expect the previous page limits and broader tool listings.
Keep the migration ledger, grants and revocations, audit, review marks,
pending decisions, drafts, clearance records and cancellations. Check the
saved states before resuming. Undoing the code cannot reverse a completed
decision. Do not replay effects. For hosted installations follow
[hosted recovery](../OPERATIONS.md#hosted-worker-recovery).

## Update MCP tool discovery

Checked locally on 2026-12-20 at 10:40 UTC against Stump
`d5c7b79719f6fc008b29e3ccb3342ca1187cc8a6`. Base #967
(`3964f76b29405d0099b0c2f28637044201cf0b04`) keeps #964 scope checks,
#965 queue pagination and the existing Stump adaptations. Refresh the
recorded door together, including `tool-list.ts`, `index.ts`, `transport.ts`
and `subscriptions.ts`. The CLI pin and database stay unchanged.

In `src/stump/agent-door/index.ts`, `filterTools` uses the native role
already resolved by `stumpPeople`. It tests the declared roles of agent
actions and leaves eligible Base tools alone. It reads no records and
writes nothing. The door still records request capacity. Keep call,
approval and effect checks in place. The separate local credential
`currentScopes` change touches this same file. Keep both options when
integrating it and regenerate the edition lock. Local credentials here
still receive the tool scopes on authentication. Test narrower grants
with separately scoped Business bearers. Issuing one does not revoke an
earlier bearer.

After building, run `node --test tests/stump/agent-*.test.mjs` with
Chromium available. On the parent, a viewer still saw draft writing,
idea management and inbox replies. Expect those names to disappear for
both credentials while draft and inbox reads remain. The held idea write
after demotion ends refused with `execution_failed` during approval,
while a direct call returns `forbidden`. Check the stored result before
retrying. Stump declines subscriptions. In a door that offers them, the
initial list and each poll use the same eligibility checks.

The parent’s journey covered only a standard draft save. Keep the existing
single-post recovery and verify the first record of a separate synthetic
Bluesky thread. Cancelling its one unsent part with the verified
`after_post` must compute both `standard` and `live` for the publishing
queue. Keep the verified prefix through approval and replay.

To reverse locally, stop the Worker, back up the installation and restore
the parent door, copy record, Stump adapter and action runner with their
matching manifest, fixtures and source lock. Restart on the retained
storage. The broader list returns, while direct refusals and both queue
cursors remain in force. Compare drafts, revoked credentials and pending
approval evidence across the switch. Preserve audit, clearance, review
and cancellation records. Never replay a decision or publication to undo
discovery. For hosted recovery follow [the recovery procedure](../OPERATIONS.md#hosted-worker-recovery).
