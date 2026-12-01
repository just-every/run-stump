# Adapt Stump for a business

Start from your adaptation branch. Keep a working installation at the current
revision and make test changes in a separate checkout. Use a [local installation
archive](docs/data.md) when you want to test an upgrade with its records.

## Configure the installation

| File | Owns |
| --- | --- |
| `src/branding.json` | Display name for the Lobby, sign-in and workspace. Six-digit hex accent for signed-in navigation and form controls. |
| `src/stump/profile.json` | Listening introduction, watch category label and default watch interval. |

Pick a colour with enough contrast for icons and focus on light backgrounds.
The workspace mark and artwork live under `public/`. Set the separate public
run site's copy in `src/site/` when adapting that site.

For Listening, choose a `watchCategoryLabel` people recognise and set
`watchIntervalMinutes` to an integer from 5 to 1440. Both the new-watch form
and the person and MCP actions use that interval when creating a watch.
Individual watches keep their saved interval. You can override it under
**Alerts (optional)** or with the `interval_minutes` action argument.
The category is optional. Its stable action and CSV field name is `category`,
independent of the UI label. [Juniper Legal](examples/juniper-legal/) uses
**Practice area** and a 60-minute interval.

Restart local development after changing the files. Fresh setup uses the
name and colour from `src/branding.json` unless setup answers override them.
Run `rer run source:lock` and commit the lock and both configuration files on
the business's adaptation branch. Back up that revision and its migrations
along with the installation archive.

## Carry a record field through the app

Use the built-in watch category when one text field is enough. A new field on
another record type needs a forward migration in `migrations/core/`, a store
and presenter change, and the create and update schemas in the corresponding
`src/stump/tools/` file. The signed-in app and MCP call that same action.
Use a nullable column or a migration-supplied default for existing rows.

For a searchable field, have the list and CSV apply the same matching rules.
Use `csvCell` from `src/stump/data/csv.ts` so exported text is quoted and opens
as text in a spreadsheet. Check the field's table and transforms in
`scripts/stump/archive-policy.mjs`. Stump includes its `stump_*` tables
unless excluded, so ordinary new columns travel with their rows. Credentials
and private inputs need explicit exclusion or scrubbing.

Run `rer build` and the relevant `node --test tests/stump/*.test.mjs` file
against the resulting Worker. For Listening and CSV, run
`node --test tests/stump/watches.test.mjs tests/stump/ledger-stack.test.mjs`.
Run `rer verify` for the seed's checks. Use the [restore and upgrade
drill](docs/data.md#rehearse-an-upgrade) to check the new field on older data
and on a restored archive.
