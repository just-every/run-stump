Back up your installation, restore it, take a copy of a working list, or erase a person
when they ask.

## Export a working list

In **Listening**, **Export CSV** downloads the watches that match the current
search. Searches match a name or category. The CSV contains the watch ID, name,
category and polling interval in minutes. [Ledger exports](/docs/ledger) use the
filters on that screen. Both downloads are useful for reporting.
The import screen accepts supported source exports such as Buffer. Your agent can
bring in [any other tool](/docs/switch-from-metricool), such as Metricool or Later. In a
Stump linked to a Business the owner can close this to every agent, under
[Records coming in](/docs/agents#records-coming-in).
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

Move out in the order you moved in. Have everyone stop writing here and collect the posts. Before you schedule them elsewhere, [pause publishing](/docs/pause) here, so that nothing goes out from both, and leave it paused. Where the other service can pause its queue too, pause it before you load the posts there, compare every post, account and time with the list from here, and let that queue run last. Once the other service has everything, disconnect each account under **Settings → Accounts**: its scheduled posts become drafts, so resuming cannot send them. A hand-off someone posted without recording the link is not in the ledger, so collect those links first. `stump.drafts.revise` with `discard` drops a post for good. Look at a post whose state is `uncertain` on its network first: it may be out already. Keep a `.rer` archive as well.

Buffer takes a queue as one [CSV file per channel](https://support.buffer.com/article/926-how-to-upload-posts-in-bulk-to-buffer) with the columns `Text`, `Image URL`, `Tags` and `Posting Time` (`YYYY-MM-DD HH:mm`, in the channel's time zone), up to 100 posts at once on a paid plan and 10 on the free one. (Read on 23 December 2026.) It takes one picture per post from a public web address, so put the pictures on your site first or add them by hand. Threads, link cards, alt text and posts that are already published cannot come in that way. Every row carries a posting time, so leave drafts and stopped posts out of these files, or they go onto the queue: hand them over as a list to copy from.

## Back up an installation

A backup is three things, kept together in private storage:

```sh
rer dev --stop
rer export --output exports/stump.rer
cp .dev.vars exports/stump.dev.vars
git bundle create exports/stump-source.bundle HEAD
git rev-parse HEAD
```

1. **The archive**, `stump.rer`: every record Stump keeps, with uploaded
   pictures and files. Those live in the database, so the export counts them
   as records and says "0 files". If you use preview, stop it before exporting.
2. **The private settings**, `.dev.vars`. They hold `INSTALLATION_KEY`, which
   locks the saved sign-ins and keys. The archive itself holds no sign-in or key.
3. **The source it runs from**: the Git revision, and the bundle that carries
   it when your own branch is not published anywhere else.

Git ignores `exports/`. All three are private. Afterwards start Stump again with
[the command that keeps it running](/docs/install#start-it-again). A hosted
installation cannot be exported this way: `rer export --target remote` answers
with the command that saves its database.

## Restore

Restore into an empty checkout of the backed-up revision, with the absolute
path to your archive and the original owner email. Keep the original
installation stopped: two copies with working sign-ins would both post.

```sh
git clone stump-source.bundle stump-restored
cd stump-restored
rer install
rer import --input /absolute/path/to/stump.rer --yes
rer setup --owner-email owner@example.com
rer dev
```

Every record comes back. A restore changes what could act without you:

- **Scheduled posts** arrive paused, each with its old time. Schedule again the ones you still want.
- **Accounts** arrive expired, also one you had disconnected. Reconnect only the ones you still use.
- **Keys** have to be entered again: the AI provider, your own network apps, Slack and webhook alerts, and the Orbit and Vane connections.
- **Agents** need new credentials, and requests that waited for a yes have expired.
- **Review links** are revoked, and **teammates** other than the owner need a new invitation.
- **External sign-in** is off. Relink the identity provider before enabling it again.

To prove that a copy is complete, run `rer export` in it before its first start
and compare the two archives. Each is JSON lines: a manifest that counts the rows
of every table, then the rows. The files themselves never match, because
starting a copy changes records and each export advances the sign-in generation.
The list above is the only other difference to expect, and
`scripts/stump/archive-policy.mjs` gives it table by table.

## Restore a backup made before an erasure

An older backup still holds everyone erased since, and has none of the stops
made since. Restore the newest one you have if you can. If it has to be an older one:

1. First, on the installation you are replacing, have your agent call
   `stump.data.erase` with `{"action": "export"}` and save the answer. It names
   nobody. If that installation no longer starts, restore its newest backup in
   another folder and ask there. Save this answer beside your backups after every
   erasure, for the day neither is left.
2. There too, note what was stopped: blocked authors (`stump.watches.manage`
   `list`), excluded venues (`stump.venues.manage` `list`), Pause
   (`stump.calendar.pause` `state`), disconnected accounts, teammates who left,
   and lasting yeses taken back (**Settings, Agents**).
3. Restore the older backup into a checkout of the Stump version you use now,
   not the one it was made with, and start it. Before anyone uses it, call
   `stump.data.erase` with `{"action": "reapply", "erasures": …}` and the saved
   `erasures`. Everyone on the list is erased again and later polls keep them
   out. Erase nobody else there before this.
4. Repeat the stops you noted. The older archive also brings back the lasting
   yeses it held: look under **Goes out without asking you** in **Settings,
   Agents** before you give an agent new access.
5. Make a new backup. Then delete the older ones and the replaced
   installation: they still hold the people you erased.

With no saved list, erase each person again from your own record of who asked.

`rer import --journal` is no way around this. Given the later backup, it restores
nothing when that one holds an erasure or a stop the older one lacks, and names
it: a pause, a stop from the Business, a blocked author, an excluded venue, a
disconnected account, a removed teammate, a revoked agent or signing key, a
lasting yes taken back, a stricter answer for agents or one taken away, imports or
mail turned off, a muted watch, a retired claim, a changelog no longer read, or a
planned post that was discarded. Restore the later backup alone instead. It does
not look at limits you lowered or roles you narrowed: check those yourself.

## Update

[OPERATIONS.md](https://github.com/just-every/run-stump/blob/main/OPERATIONS.md#update-a-local-installation)
gives your agent the steps in order, and the way back. If you changed Stump's
source yourself, try the update on a restored copy first.

## Repair an installation

Back up first, also when Stump does not start: none of the backup commands needs it running.

- **Nothing was posted.** Look whether Stump is running, and
  [start it](/docs/install#start-it-again). Posts whose time passed long ago are
  [held for you](/docs/pause#when-stump-itself-was-not-running), not sent late.
- **One account reads expired.** Reconnect it, then schedule its held posts
  again. See [accounts](/docs/accounts#when-an-account-stops-working).
- **Every account reads expired and the AI key is asked for again.** The
  `INSTALLATION_KEY` they were locked with is gone from `.dev.vars`; a start
  without one makes a new one. Put the old line back from your backup and
  restart, and everything opens again. Only when no copy is left, reconnect
  each account and enter each key again.
- **An update stopped half way.** Start Stump again. It finishes the database
  steps that are missing. See
  [OPERATIONS.md](https://github.com/just-every/run-stump/blob/main/OPERATIONS.md#it-stopped-working).

## Erase a person

Stump erases a person outside the company, such as a journalist or someone who engaged with a post, or a former team member. Their personal data leaves findings, the inbox and venue records; ledger entries keep the post with an anonymous reference.

Name an engager by their handle on each network or source, such as their X handle and their Hacker News name. Each handle is matched only on its own network, so someone else with the same name elsewhere is left alone. On Facebook the handle is the person's name as it shows there, and a full name also finds the posts and answers that mention it without an `@`. Two people can share a name, so search the ledger for it before you erase. A journalist who also wrote to you is erased twice: as a press contact, and by their handles.

Two journalists can share a name. A venue of that name at another publication stays, and so does, when you apply a saved list again, a press contact of that name with another address. The answer lists them as `same_name_venues` and `same_name_contacts`. If one is the same person after all, erase that contact too; for a venue, record them as a press contact at its publication and erase that contact.

Posts the company made that name the person are listed for deletion at each network, each with its outcome, because a post already read or copied cannot be recalled. Stump deletes a post at its network only when its own publishing recorded that post on a company account. A post on a member's own account, a hand-off the member posted, or a post whose address a correction set is listed for removal by hand. A post stays, named as kept, when any ledger entry for that post is under legal hold.

An erased engager stays erased: later polls, overlap windows and backfills do not collect their posts again, and nothing alerts with them. Stump keeps only a digest of each erased post's address and of the person's handle on each source, never the address or handle itself.

A backup made before the erasure still holds the person. Make a new one and delete the older ones, or [apply the erasure again](#restore-a-backup-made-before-an-erasure) when you restore one.

A journalist's name leaves their pitches in every form, in any case and in every revision, and what an outreach list import kept of them leaves too: their venue, the entries aimed at them and the uploaded file. Uploading the same list again is refused.

Copies an agent's earlier calls hold, and the record of a refused action, lose the person as well; an agent repeating a read gets current records. If the person was already sent to Orbit, the answer lists each send so you can erase them there too.
