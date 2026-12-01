Keep a copy of the records your company keeps in Stump, and erase a person when they ask.

## Back up the installation

Stop the app and any preview before exporting. From the adapted checkout, use
a new file for each backup.

```sh
git rev-parse HEAD
rer export --output /absolute/path/to/stump-before-upgrade.rer
node scripts/stump/archive-inspect.mjs /absolute/path/to/stump-before-upgrade.rer
```

Keep the source commit with the archive. Store the archive privately because
it contains company and personal data. The inspect command reads and verifies
the entire archive and prints table counts, the content fingerprint, exclusions
and migration names. Treat the underlying archive as private even if no network
credentials are present.

The archive includes venues and rules, people and roles, products and claims,
drafts and revisions, hand-offs, ledger records, findings and settings. It also
includes data in supported tables and columns added by your adaptation. Session
credentials, active email sign-in links, provider app secrets, the AI key,
and alert destinations do not travel. The archive normalizes scheduled posts to
paused, connected accounts to waiting for reconnect, and agent credentials to
revoked. People, their roles and historical references retain their original IDs.

## Restore into a fresh checkout

Keep the source installation intact. Start with an empty checkout of the exact
adapted commit that wrote the archive, or a newer commit with confirmed compatible
migrations. From your source checkout, make a clean destination:

```sh
git worktree add --detach ../stump-restore <adapted-commit>
cd ../stump-restore
```

Use an absolute archive path outside the destination checkout, or place an
archive copy in its `exports/` directory. Run these commands in the destination,
with the archived owner's email and a free port:

```sh
rer install
rer import --input /absolute/path/to/stump-before-upgrade.rer --yes
rer export --output /absolute/path/to/stump-restored.rer
node scripts/stump/archive-inspect.mjs /absolute/path/to/stump-before-upgrade.rer /absolute/path/to/stump-restored.rer
rer setup --owner-email owner@example.com --port 8790
rer dev
```

Import applies the destination's declared migrations and refuses an occupied
installation. Run it before `rer setup` or `rer dev`, which would create an
owner. Compare archives before signing in or changing records; the comparison
checks record contents, objects and schema while allowing a new export timestamp.
Exports made before provider-generation normalization may differ on the first
round trip. The current policy keeps that installation-local counter stable in
archives and revokes old login links on import. A schema-changing upgrade can
also add fields and change the fingerprint. Inspect the inventories
and check representative records in the app in those cases.

Open the destination's private sign-in link as the archived owner. Check the
team, draft history and any custom fields. Active teammates sign in again with
their existing roles. In **Settings › Team**, use **Renew invitation** for
anyone still waiting to sign in. Reconnect accounts and integrations, re-enter
private settings, issue fresh agent credentials and review paused posts before
rescheduling them. [Team sign-in and role checks](/docs/team)

Use the app's **Settings › Import** for reviewed record imports, such as venue
lists and Buffer history. The `.rer` archive restores an installation through
the CLI. The commands above use local storage. [Upgrade and rollback](/docs/upgrade)

## Erase a person

Stump erases a person outside the company, such as a journalist or someone who engaged with a post, or a former team member. Their personal data leaves findings, the inbox and venue records; ledger entries keep the post with an anonymous reference.

Name an engager by their handle on each network or source, such as their X handle and their Hacker News name. Each handle is matched only on its own network, so someone else with the same name elsewhere is left alone.

Posts the company made that name the person are listed for deletion at each network, each with its outcome, because a post already read or copied cannot be recalled. Stump deletes a post at its network only when its own publishing recorded that post on a company account. A post on a member's own account, a hand-off the member posted, or a post whose address a correction set is listed for removal by hand. A post stays, named as kept, when any ledger entry for that post is under legal hold.

An erased engager stays erased: later polls, overlap windows and backfills do not collect their posts again, and nothing alerts with them. Stump keeps only a digest of each erased post's address and of the person's handle on each source, never the address or handle itself.

A journalist's name leaves their pitches in every form, in any case and in every revision, and what an outreach list import kept of them leaves too: their venue, the entries aimed at them and the uploaded file. Uploading the same list again is refused.

Copies an agent's earlier calls hold, and the record of a refused action, lose the person as well; an agent repeating a read gets current records. If the person was already sent to Orbit, the answer lists each send so you can erase them there too.
