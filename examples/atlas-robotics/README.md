# Atlas Robotics

Atlas Robotics is a fictional 120-person warehouse robotics company in Berlin.
Its communications lead owns the workspace. Lena Hoffmann, a field engineer,
contributes warehouse test notes. A communications editor decides what goes
into the publishing queue.

## Apply the example

Create a separate checkout so Stump's generic source and data stay available.
Run this from the seed checkout containing this example:

```sh
patch="$PWD/examples/atlas-robotics/atlas.patch"
git worktree add -b atlas-robotics ../stump-atlas HEAD
cd ../stump-atlas
git apply --check "$patch"
git apply --index "$patch"
rer install
node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock >/dev/null
git add sources.lock.json
node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check
git commit -m 'Adapt Stump for Atlas Robotics'
rer dev
```

Keep the adapted branch in your fork. The same patch applies to the upstream
`v0.1.2` and `v0.1.3` tags for the historical merge drill below.

## What to try

- **Brand.** Atlas Robotics and blue `#2356AF` start with the existing
  `src/branding.json` setup input. The patch customizes installed-product copy
  and the signed-in accent. In product setup, enter **Atlas Robotics** as the
  company and add **Atlas Tug 400**, an autonomous cart mover for warehouse
  replenishment. No network accounts are needed to record a product.
- **Model code.** In **Settings › Brand**, add or edit a product and enter the
  internal model code `AR-T400`. Search for `t400` in **Search products**.
  The code appears in the list, is available through
  `stump.brand.manage / product_list` with `product_query`, and travels in the
  installation archive. Existing products have an empty code. This uses an
  additive migration and edits the shared action, record and Brand screen
  because Stump has no product-field extension mechanism. A data export
  automatically picks up the new column in the existing `stump_products` table.
- **Scheduling.** A new Compose session defaults to `Europe/Berlin` so staff
  travelling outside Germany see Berlin time by default. An explicit browser choice and the initial default from a selected account's
  configured queue still take priority.
  The existing account queue zone is set in **Settings › Publishing**. A
  workspace-wide fallback has no setting, so the patch sets it in Compose.
- **Contributor.** Invite `lena.hoffmann@atlas-robotics.example` from
  **Settings › Team** as a Contributor and Employee. Choose her name at
  `/signin` in the browser that opened the private local sign-in link. Write a
  warehouse test note. With a connected account, write it in **Compose**.
  For a local drill without a provider, call `POST /app/api/actions/stump.drafts.write`
  with `action: "create"`, `format: "post"`, `person_id` from
  `/app/api/me` and the note as `text`, in Lena's browser session. Check
  that Lena can create a draft and cannot publish it or invite another
  teammate. Use the [team guide](../../docs/team.md) to verify the role.
  Use the pending-invitation test below with a second
  address, such as `jonas.weber@atlas-robotics.example`.

## Rehearse a release and restore

For the historical drill, apply the patch to `v0.1.2`, refresh its source lock
and make a commit. Populate the example data, keeping Jonas's invitation
waiting, then stop the app and take a backup. From the adapted commit, merge
`v0.1.3` in a rehearsal checkout. The relay settings, auth and mail source,
version declarations and the new relay test merge independently of the Atlas
changes. Git also merges the independent hash changes in `sources.lock.json`
and the lock check passes. Regenerate and check it after resolving any release
with overlapping edits. This release has no new migrations. The Atlas migration
keeps its original filename and contents.

Use the [upgrade guide](../../docs/upgrade.md) for the merge and the
[backup and restore guide](../../docs/data.md) to restore the archive before
launching a fresh adapted checkout. Check that `AR-T400`, the field note and
Lena's Contributor role survive. Renew Jonas's invitation from **Settings ›
Team** and confirm that he signs in with his original role. Run the restore
exercise on the seed revision containing the renewal fix.

For the example's focused checks, stop the app and run:

```sh
rer run typecheck
rer build
node --test tests/stump/atlas.test.mjs tests/stump/setup.test.mjs
```
