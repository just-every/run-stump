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
and run `rer verify` when changing code.
