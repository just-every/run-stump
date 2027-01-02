# Operate Stump

For whoever keeps an installation running, usually the owner's agent. Each
section is a task with its steps in order. Run the commands in the Stump
checkout. If your shell has no `rer`, write `npx -y @runeditrun/rer` instead.

- [Start it, and keep it running](#start-it-and-keep-it-running)
- [Back up](#back-up)
- [Restore](#restore)
- [Update a local installation](#update-a-local-installation)
- [Go back to the version before](#go-back-to-the-version-before)
- [It stopped working](#it-stopped-working)
- [Deployment](#deployment) and [Hosted Worker recovery](#hosted-worker-recovery)

Records that come from another product go through the signed-in import screen,
`/app/import`, with a review and Undo. The archives below are for this
installation only.

## Start it, and keep it running

```sh
rer dev --detach
```

Posts go out only while Stump runs, on a computer that is awake. It runs until
someone stops it with `rer dev --stop` or the computer restarts, also when
nobody opens it. With `--detach` it goes on after the terminal closes. Nothing
starts it again by itself: run the command after a restart, or
[deploy it](#deployment) so it does not depend on one computer.

`rer dev` also installs the locked dependencies and applies the database
migrations that are pending. Its output does not mention the migrations. Setup
and install for a real owner are in [RUN-LOCALLY.md](RUN-LOCALLY.md).

## Back up

```sh
rer dev --stop
rer export --output exports/stump.rer
cp .dev.vars exports/stump.dev.vars
git bundle create exports/stump-source.bundle HEAD
git rev-parse HEAD
```

Move all of it to private storage, outside the checkout, then start Stump again. The archive has
every record and no sign-in or key; `.dev.vars` has the `INSTALLATION_KEY` that
locks those in the database. The [data guide](docs/data.md) says what each part
is for.

Take a new backup before every update, and after every erasure of a person.

## Restore

1. Clone the bundle, or the repository, into a new folder at the backed-up revision.
2. `rer install`, then `rer import --input /absolute/path/to/stump.rer --yes`,
   then `rer setup --owner-email` with the owner's original email. Import needs an
   empty installation, so it comes before setup and before the first start.
3. If the backup is older than an erasure or a stop, follow
   [Restore a backup made before an erasure](docs/data.md#restore-a-backup-made-before-an-erasure)
   before anyone uses it.
4. Start it. Never run it beside the original: both could post.
5. Tell the owner what now waits for them: accounts to reconnect, keys to enter,
   scheduled posts that arrived paused, teammates to invite again. The
   [data guide](docs/data.md#restore) has the whole list and how to compare a copy.

## Update a local installation

**Updating from v0.1.81?** [Check sent posts](docs/adapt-stump.md#check-sent-posts-when-updating-from-v0181)
across accounts, finish or take back running imports and cancel waiting reviews.
Preview updates again after switching. Past imports need manual checks.

**Updating from v0.1.80?** Check [Buffer and posts files](docs/adapt-stump.md#check-buffer-and-posts-files-when-updating-from-v0180)
that may have erased figures or links. The update does not bring them back.

**Updating from v0.1.79?** [Check setup names](docs/adapt-stump.md#check-setup-names-when-updating-from-v0179)
after refreshing your tabs. Earlier saves stay as they were.

**Updating from v0.1.78?** Check [Hootsuite figures](docs/adapt-stump.md#check-hootsuite-figures-when-updating-from-v0178)
a later report may have erased. The update does not bring them back.

**Updating from v0.1.77?** Check [mixed X imports](docs/adapt-stump.md#check-mixed-x-imports-when-updating-from-v0177)
and [held venue posts](docs/adapt-stump.md#check-held-venue-posts-when-updating-from-v0177).
Existing duplicates stay until you reconcile them.

**Updating from v0.1.76 or earlier with existing hand-offs?** [Protect the drafts
first](docs/adapt-stump.md#protect-drafts-when-updating-from-v0176).
On v0.1.76, reading a queue or brief can run a lapse and cancel a later
save if the hand-off has no recorded draft revision. **Today** also
reads that queue. Stop the app and timers, preserve the revisions and
files and reconcile copies and actual posts. Leave the old app stopped
after backup. Defer step 2 until you have checked those jobs and pending
requests on the new version with its own assets.

1. **Read what the new version changes.** `RELEASE.json` at the new tag has
   `breaking`, `migrations` and `agentUpdateInstructions`. Check intervening
   versions too. Follow the release’s precautions before the general steps below.
2. **Have the owner answer the requests that wait for a yes** in **Settings,
   Agents**. A new version may refuse a yes to an older request. Nothing is sent then,
   and the agent has to ask again.
3. **Choose a quiet time.** A post whose time passes while Stump is stopped goes
   out at the next start, or waits for the owner when it is three hours late or more.
4. **[Back up](#back-up).** Note the revision: it is the way back.
5. **Get the new version** into your own branch, so changes made for this company stay:

   ```sh
   git fetch https://github.com/just-every/run-stump.git tag vX.Y.Z
   git merge vX.Y.Z
   ```

   With changes of your own in files the release touches, try steps 5 to 7 in
   a [restored](#restore) copy first.
6. **Start it** with the command [above](#start-it-and-keep-it-running). It installs
   and migrates by itself. Do not apply migrations by hand.
7. **Check it.** `rer pnpm exec wrangler d1 migrations list DB --local` answers
   "No migrations to apply". Open **Today**, the calendar, **Settings, Accounts**
   and **Settings, Agents**: the scheduled posts have their old times, accounts
   are connected, and an agent's `tools/list` answers.

If the start is interrupted, run it again: finished migrations are not repeated.

## Go back to the version before

**For v0.1.82 to signed v0.1.81**, use [matching assets on the latest state](docs/adapt-stump.md#go-back-from-v0182-to-v0181).
Hold affected imports because figures and links can cross accounts again.

**For v0.1.81 to signed v0.1.80**, keep the same current stores and follow the
[return steps](docs/adapt-stump.md#go-back-from-v0181-to-v0180). Apply no
Buffer or posts file there, which erases what it leaves out, and no Hootsuite
report, which can replace a saved link.

**For v0.1.80 to signed v0.1.79**, use an [isolated, read-only copy](docs/adapt-stump.md#check-setup-names-when-updating-from-v0179)
for local inspection only. Do not enter a company site there.

**For v0.1.79 to signed v0.1.78, follow the [specific return steps](docs/adapt-stump.md#go-back-from-v0179-to-v0178).**
Use v0.1.78 only to inspect an isolated, read-only copy of the current
stores. A Hootsuite report applied there again erases figures it leaves out.
Undo of that import brings them back.

**For v0.1.78 to signed v0.1.77, follow the [specific return steps](docs/adapt-stump.md#go-back-from-v0178-to-v0177).**
Use v0.1.77 with its matching assets for isolated, read-only inspection of
a copy of current stores and erasure history only. Stop writers, timers and
queue reads first. Keep mixed imports isolated and recheck venue rules.
Never restore an older backup over current records, replay work or go on to
v0.1.76. Repair forward if uncertain.

**For v0.1.77 to signed v0.1.76, follow the [specific return steps](docs/adapt-stump.md#go-back-from-v0177-to-v0176).**
Even with the same store, v0.1.76 can offer the wrong revision or cancel
newer work on a read, a timer or Skip. Keep affected work isolated. If that
is impossible, leave the old app stopped. Never rewind the store or replay.

For other versions, use the following only when `breaking` is false and the
release instructions allow the previous version on the current data.

```sh
rer dev --stop
git switch --detach <the revision you noted>
rer dev --idle-timeout 31536000
```

`--idle-timeout` is for v0.1.58 and older, which otherwise stop after 12 hours
in which nobody opened them; the number is seconds, here a year.

[Back up](#back-up) first. If the version before refuses the database, restore the backup from
before the update in a new folder, and tell the owner that everything made since
the update is only in the newer installation.

## It stopped working

Do these in order. The first two change nothing.

1. **Is it running?** `rer dev` prints the address when it is. A server that was
   stopped, slept or timed out has posted nothing meanwhile.
2. **`rer doctor`** names private settings that are missing. It does not check
   the database, the saved sign-ins or the scheduler.
3. **[Back up](#back-up)** before you change anything. It works on an installation that does not start.
4. **Missing private setting.** Put the line back in `.dev.vars` from the
   backup before you start Stump. This matters most for `INSTALLATION_KEY`: with
   the line gone, `rer dev` makes a new key without saying so, and every saved sign-in and
   key reads as expired or missing until the old line is back. No copy left:
   reconnect each account and enter each key again.
5. **Start it** with the command [above](#start-it-and-keep-it-running). This also finishes an
   update that stopped half way. Check with step 7 of the update.
6. **Posts that were missed.** Those three hours late or more are held with
   "Its time passed while Stump was not running". List them for the owner, who
   gives each a new time or drops it.
7. **An account reads expired.** Its sign-in ended or was refused. Reconnect it in
   **Settings, Accounts**. Its held posts wait until someone schedules
   each one again; `resume` puts a post whose time is still ahead back on that time.
8. **Drafting fails.** Enter the AI provider's key again in **Settings,
   Connections**.

Then tell the owner what was missed, what waits for them, and what you did not
check. Never publish a held post without asking whether it still fits.

## Local data

Dev and preview use the same owner and the same data, in `.wrangler/state`.
Local sign-in uses the checkout's private key: keep the printed `RER_OPEN` link
private. Private settings are in `.dev.vars` with mode 0600 and are not copied
into build output. `rer reset --yes` deletes the data and those settings: back up first.

[The archive policy](scripts/stump/archive-policy.mjs) defines which records
travel in an archive and which values are removed or reset. Never edit an applied
migration; a schema change needs a new one. Never put a credential, an owner
secret or a resource ID in source.

## Deployment

For an existing hosted Stump, check [Hosted Worker recovery](#hosted-worker-recovery)
before upgrading or changing settings.

`rer deploy --dry-run` validates the deployment declaration and builds locally,
without a request to Cloudflare, and lists what is missing. A real deployment needs
`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, the owner's email and a mail choice;
[docs/deploy.md](docs/deploy.md) has the list. A local check does not prove that
the hosted one works, that mail arrives or that a network accepts a post.

`rer export` cannot save a hosted installation. `rer export --target remote`
answers with the command that saves its database, to run before every hosted
update. Keep `.rer/deploy/production.secrets.env` with it: that file holds the
hosted `INSTALLATION_KEY`. Do not rotate that key. Stump does not lock its saved
sign-ins and keys again under a new one, so each account would have to be
reconnected and each key entered again.

## Hosted Worker recovery

This supersedes all earlier hosted put-back advice. Returning to v0.1.19
on the same D1 can reinstate stale secrets. Never use a pre-fix receipt
with opaque secrets for a return, even if nothing seems to have changed.
Installing a newer launcher cannot add missing proof.

1. Before upgrading and before every mutation, retry and restore, run
   `command -v rer` and `rer --version` in the actual job. Verify that a
   released launcher qualified for secret inheritance is first on PATH.
   Do not bypass it with the checkout pin. Record the serving Worker version
   ID and signed source before the supported forward update.
2. Use only supported recovery after a completed deployment. Match the
   receipt's current and previous source revisions and Worker version IDs
   to the signed sources, serving Worker and recorded predecessor. Require
   upload acknowledgement that this exact successor inherited every secret
   from that predecessor without replacement. Matching names prove nothing
   about the values.
3. On every attempt recheck the serving deployment, adjacent version history,
   unchanged settings and bindings, D1 identity and schema compatibility
   including applied migrations.

If any check is uncertain, stop even during an interrupted recovery.
Preserve the serving Worker, current settings, data, receipt, journal and
private backups. Refer privately to the deployment maintainer. Never switch
versions manually, detach resources or redeploy an old checkout.
