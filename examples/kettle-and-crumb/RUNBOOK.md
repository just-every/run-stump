# Kettle & Crumb wholesale desk

Kettle & Crumb bakes in Eden Terrace and supplies 40 independent cafés in
Auckland. The wholesale team uses this desk to coordinate the weekly bake
list with partner bulletins. All names, addresses and import files here are
fictional. The installed desk uses the bakery name and its terracotta accent
(`#934421`). Times on the bakery rota use Pacific/Auckland.

## Install the bakery edition

In a fresh checkout of this revision, from the repository root, run

```sh
cp examples/kettle-and-crumb/branding.json src/branding.json
cp examples/kettle-and-crumb/profile.json src/stump/profile.json
rer install
rer run source:lock
rer setup --owner-email owner@kettlecrumb.example
rer dev
```

Use the bakery owner's mailbox for a real installation. Follow the [local
launch instructions](../../README.md#run-locally) for the private local sign-in
and first owner confirmation. In this Linux fleet, prefix `rer setup` and
`rer dev` with `python3 scripts/reap-local.py`. In workspace setup, enter
**Kettle & Crumb** for Company name and **Weekly bake list** for Product name.
Tab out of each field, wait for its saved message, then choose **Open Today**.

## Bring the old desk across

1. As owner, open **Settings → Import → Switch from Hootsuite**. Review
   `hootsuite-x.csv` and apply the four published posts. Choose **Check
   against Ledger**. All four should be present. In **Ledger**, search for
   `strawberry danishes`, then open the date in the matching row. The file
   includes the Auckland offset on each timestamp.
2. Under **Venues → Import a venue list**, choose **Spreadsheet (CSV)** and
   review `cafe-noticeboards.csv`. Expect 40 venues, zero entries, zero
   exclusions and zero refused rows. Apply the import, then **Check against
   register** for 40 records. Search for any one delivery round to find ten
   bulletins. **Export shown venues as CSV** includes the round in `category`.
   To reverse a batch, reopen its import panel, select the original format and
   choose **Undo last import**. Review any records kept because someone edited
   or used them.

## The weekly bake list

The owner handles imports and invites people in **Settings → Team**. Maia,
the wholesale coordinator, is an **Editor** who maintains the register.
Ari and Jo, the counter leads, are **Posters** who take hand-offs. Invite
each as an employee. Each accepts their own invitation before the coordinator
adds them as members of the relevant partner venue. The café membership must
already exist. See the [team guide](../../docs/team.md) for local sign-in.

When a new partner joins, use **Venues → Add venue**, choose **Newsletter**
and set **Delivery round**. Record the café's posting rules and source.
For the imported bulletins only members may post, using their own words.
Prepare a brief for a named member. **Hand it to the next member** is the
default if the first person's posting window lapses. Keep both shifts'
eligible members current. If none can take over, the hand-off expires.

## Handover and recovery

The local handover includes one additional venue, **Auckland wholesale tasting
evening**. City fringe now has eleven venues, including ten café bulletins.
In **Hand-offs**, open **First Tram café bulletin**. Ari has the Weekly bake
list brief and Jo is the second eligible venue member.

Run these commands in the bakery checkout to save a private installation
archive and start the same desk again. Choose a new filename for each backup.

```sh
rer dev --stop
rer export --output exports/wholesale-handover.rer
rer dev
```

If stop reports `SyntaxError`, repeat the stop command to confirm shutdown.
Store the archive privately with the business configuration and its source
revision. To recover, follow the [empty-checkout restore procedure](../../docs/data.md#restore)
and check the four ledger entries, 41 venues and shift assignments.
