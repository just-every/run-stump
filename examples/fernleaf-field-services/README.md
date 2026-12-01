# Fernleaf Field Services

Fernleaf is a fictional 40-person Portland landscaping and grounds-maintenance
business. Its North & Northeast, East & Southeast, and Westside crews maintain
HOA common grounds, multifamily properties and small commercial sites. A
coordinator uses Stump to track neighborhood associations, property managers'
publications and business district directories by crew territory. Crews rotate
who handles local outreach during weather and seasonal callouts.

The files here set the installed app name and fern-green accent, describe the
crew's outreach on the venue page, and add the optional **Crew territory**
field. New hand-offs default to the next eligible venue member when they
lapse. If nobody else can take a hand-off, the queue records the expiry and
its reason.

## Try the example

From a fresh checkout of this branch, copy the example files into the edition
and launch it:

```sh
cp examples/fernleaf-field-services/branding.json src/branding.json
cp examples/fernleaf-field-services/profile.json src/stump/profile.json
rer dev
```

Use the [local launch guide](../../README.md#run-locally) if this container
needs pinned tools or a child reaper. Open the private sign-in link and
complete the local owner step if prompted. The example uses
[edition settings](../../docs/adapt-stump.md) and needs no external accounts.

1. In **Venues**, add a **Newsletter** named **Montavilla Grounds Notes** at
   `https://montavilla.example/news`. Set **Crew territory** to **East &
   Southeast**.
2. Back in **Venues**, search for `southeast` and export the shown venues as
   CSV. The row for Montavilla has `East & Southeast` in its `category`
   column.
3. In **Settings → Brand**, add **Seasonal grounds maintenance** as a product.
   Open the newsletter, set **Posting** to members only in the venue rules,
   then open **Hand off** in **Routes**. **Hand it to the next member** is
   selected. Pick a different option if that is the right choice for this item.
