Back up your installation, take a copy of a working list, or erase a person
when they ask.

## Export a working list

In **Listening**, **Export CSV** downloads the watches that match the current
search. Searches match a name or category. The CSV contains the watch ID, name,
category and polling interval in minutes. [Ledger exports](/docs/ledger) use the
filters on that screen. Both downloads are useful for reporting.
The import screen accepts supported source exports such as Buffer.
Use the installation archive to restore watches and their settings.

## Take everything to another service

An agent the company connected can collect all of it, and so can a person for the ledger:

| What | How |
| --- | --- |
| Published posts, links and results | **Ledger → Export CSV**, or `stump.ledger.search` with `export_csv`. One export holds up to 20,000 entries, and `truncated` says when there were more |
| Scheduled posts, drafts and held posts | `stump.drafts.revise` with `list` for each `state`: `scheduled`, `paused`, `held`, `uncertain`, `ready` and `draft`. A row has the text or the parts of a thread, the account, `scheduled_at` in UTC with its `time_zone`, and `options.link` for a link card |
| Pictures | `stump.drafts.revise` with `get` names each post's pictures under `media`. `stump.items.media` with `get` and that `media_id` answers the file in base64 with its name and alt text |
| Posts a person still has to publish by hand | `stump.handoffs.manage` with `queue` |
| Posting times | `stump.calendar.plan` with `slots` |

Move out in the order you moved in. Have everyone stop writing here and collect the posts. Before you schedule them elsewhere, [pause publishing](/docs/pause) here, so that nothing goes out from both, and leave it paused. Once the other service has everything, disconnect each account under **Settings → Accounts**: its scheduled posts become drafts, so resuming cannot send them. A hand-off someone posted without recording the link is not in the ledger, so collect those links first. `stump.drafts.revise` with `discard` drops a post for good. Look at a post whose state is `uncertain` on its network first: it may be out already. Keep a `.rer` archive as well.

Buffer takes a queue as one [CSV file per channel](https://support.buffer.com/article/926-how-to-upload-posts-in-bulk-to-buffer) with the columns `Text`, `Image URL`, `Tags` and `Posting Time` (`YYYY-MM-DD HH:mm`, in the channel's time zone), up to 100 posts at once on a paid plan and 10 on the free one. (Read on 23 December 2026.) It takes one picture per post from a public web address, so put the pictures on your site first or add them by hand. Threads, link cards, alt text and posts that are already published cannot come in that way.

## Back up an installation

Use a `.rer` archive for recovery. It holds database records including watches
and their categories, venues and rules, people, voice guides, products and
claims, posts and revisions, the ledger, findings and stored settings.

```sh
rer dev --stop
rer export --output exports/stump.rer
```

If you use preview, stop it before exporting. Keep the archive in private
backup storage, with the Git revision that produced it. The archive contains
company records. The checkout's `exports/` directory is ignored by Git.

Branding, profile settings in source, migrations and private runtime settings
are separate. Keep your adaptation branch and the exact release it builds
from in version control. Use your private configuration store to recover
credentials separately.

## Restore

Use a separate checkout at the backed-up revision for a recovery drill.
Install dependencies, then import before you set up an owner or start the app.
Run these commands in that checkout, with the absolute path to your archive
and the original owner email.

```sh
rer install
rer import --input /absolute/path/to/stump.rer --yes
rer setup --owner-email owner@example.com
rer dev
```

Open the local owner entry and check a few known records and exports.
Connected accounts need to be reconnected, scheduled posts arrive paused,
and agent credentials arrive revoked. An older archive brings back the lasting
yeses it held, also one taken back since: look under **Goes out without asking
you** in **Settings, Agents** before you give an agent new access. They count
only at the address they were given on. Re-enter provider credentials and
alert destinations as needed. External sign-in is off after restore. Relink
the identity provider before enabling it again. Each export advances the
archived sign-in generation, so re-exporting a restored installation changes
that metadata and the archive checksum. Compare the restored records when
checking a round trip. The checkout's `RUN-LOCALLY.md` documents the path
rules and additional restore flags.

## Rehearse an upgrade

1. At the current revision, stop the app, export an archive and record the
   Git revision that goes with it.
2. Restore the archive into a separate checkout. For an additive schema change,
   also try restoring directly into an empty checkout of the candidate revision.
   Keep all the original migration files. The restore checks their history.
3. In the rehearsal checkout, stop the app and switch to the candidate
   revision, keeping the business's profile files. Run `rer dev` to install
   the pinned dependencies and apply pending local migrations.
4. Confirm that existing records still open and keep their saved values.
   Create a record using the new field. Search for it, export its working list
   and use a fresh installation archive to verify that it survives restore.
5. Keep the original archive and source revision for rollback. If the upgrade
   fails, restore that pair in a separate empty checkout. Keep the upgraded
   state available if it has writes you need to reconcile.

## Erase a person

Stump erases a person outside the company, such as a journalist or someone who engaged with a post, or a former team member. Their personal data leaves findings, the inbox and venue records; ledger entries keep the post with an anonymous reference.

Name an engager by their handle on each network or source, such as their X handle and their Hacker News name. Each handle is matched only on its own network, so someone else with the same name elsewhere is left alone.

Posts the company made that name the person are listed for deletion at each network, each with its outcome, because a post already read or copied cannot be recalled. Stump deletes a post at its network only when its own publishing recorded that post on a company account. A post on a member's own account, a hand-off the member posted, or a post whose address a correction set is listed for removal by hand. A post stays, named as kept, when any ledger entry for that post is under legal hold.

An erased engager stays erased: later polls, overlap windows and backfills do not collect their posts again, and nothing alerts with them. Stump keeps only a digest of each erased post's address and of the person's handle on each source, never the address or handle itself.

A journalist's name leaves their pitches in every form, in any case and in every revision, and what an outreach list import kept of them leaves too: their venue, the entries aimed at them and the uploaded file. Uploading the same list again is refused.

Copies an agent's earlier calls hold, and the record of a refused action, lose the person as well; an agent repeating a read gets current records. If the person was already sent to Orbit, the answer lists each send so you can erase them there too.
