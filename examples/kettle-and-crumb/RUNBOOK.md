# Kettle & Crumb wholesale desk

Kettle & Crumb bakes in Eden Terrace and supplies 40 independent cafés in
Auckland. The wholesale team uses this desk to coordinate the weekly bake
list with partner bulletins. All names, addresses and import files here are
fictional. Times on the bakery rota use Pacific/Auckland.

## Install the bakery edition

In a fresh checkout of this revision, from the repository root, run

```sh
cp examples/kettle-and-crumb/branding.json src/branding.json
cp examples/kettle-and-crumb/profile.json src/stump/profile.json
rer install
rer setup --owner-email owner@kettlecrumb.example
rer dev
```

Use the bakery owner's mailbox for a real installation. Follow the [local
launch instructions](../../README.md#run-locally) for the private local sign-in
and first owner confirmation. In workspace setup, enter **Kettle & Crumb**
and choose **Open Today**.

## Bring the old desk across

1. As owner, open **Settings → Import → Switch from Hootsuite**. Review
   `hootsuite-x.csv` and apply the four published posts. Choose **Check
   against Ledger**. All four should be present. Open Ledger and look for the
   strawberry danish announcement. Each timestamp in the file includes its
   Auckland offset.
2. Under **Venues → Import a venue list**, choose **Spreadsheet (CSV)** and
   review `cafe-noticeboards.csv`. Expect 40 venues, zero entries, zero
   exclusions and zero refused rows. Apply the import. Searching for any one
   of the four delivery rounds should return ten bulletins. **Export shown
   venues as CSV** includes the round in the `category` column.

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
