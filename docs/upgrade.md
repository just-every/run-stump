# Upgrade an adapted Stump

Keep your business changes in commits above a released Stump tag. Record the
last merged tag and your own working commit with each backup. Both are needed
to reconstruct the source, including the migrations the archive expects.
The seed repository includes a worked Atlas Robotics example under `examples/atlas-robotics/`.

## Rehearse in a separate checkout

1. Stop writes and [export an installation archive](/docs/data). Keep the archive
   and the source commit that produced it together in your backup storage.
2. Fetch tags from your configured Stump upstream. If your `origin` is your
   business's fork, use a separate upstream remote. Add it once with
   `git remote add upstream https://github.com/just-every/run-stump.git`,
   or substitute `origin` below if it already points to Stump. Read the
   release notes and compare the incoming paths to the paths your business changed.

   ```sh
   git fetch upstream --tags
   git diff --name-status vOLD..vNEW
   git diff --name-status vOLD..HEAD
   git diff vOLD..vNEW -- migrations/core package.json pnpm-lock.yaml
   git worktree add -b stump-upgrade ../stump-upgrade HEAD
   cd ../stump-upgrade
   git merge --no-commit --no-ff vNEW
   ```

3. Review every incoming and overlapping path. For source conflicts, combine
   the incoming behavior with the business change and run the affected
   journeys. Keep the incoming release version; if both sides changed
   dependencies, merge the declarations in `package.json` first and resolve
   the pnpm lock with the pinned package manager. If only the tag changed the
   lock, retain its lock as part of the merge.
4. Keep every applied SQL migration byte-for-byte. Check for independently
   added files with the same migration number. Resolve numbering on a
   disposable branch before either new file runs against shared data. If
   both histories already ran, keep both original files and rehearse their
   combined history and any necessary corrective migration on copies of those
   databases.
5. Resolve generated files last. If the source lock conflicts, run
   `git checkout --ours -- sources.lock.json` and `git add sources.lock.json`
   to clear its merge markers. Regenerate the lock from the resolved, staged
   tree. If routes conflict, stage a temporary side and run `rer build` to
   regenerate `src/routeTree.gen.ts`. Resolve `CONTRACT.md` before generating
   its views and refreshing the source lock.

   ```sh
   rer install
   node src/base/contract-docs.mjs write
   git add -u
   # Stage any untracked resolved source files as well.
   node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock >/dev/null
   git add sources.lock.json
   node src/base/contract-docs.mjs check
   node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check
   git diff --cached --check
   rer check --profile first-party
   rer verify
   ```

6. Commit the rehearsal merge. Restore your archive in a fresh checkout of it
   before starting the app. Use the original adapted commit as an
   intermediate restore if the archive and the new source cannot be restored
   directly. For example, an archive can be refused when a migration rewrites
   records after the archive was made. Restore at the source commit first,
   stop the app and then move the rehearsal checkout forward with its restored
   database. Use `rer setup` with the existing owner to apply the new local
   migrations before starting it.
7. Sign in as the owner and a real narrower-role teammate. Check representative
   records and draft history, the business-specific field and workflow, and
   actions that should be refused. Review reconnects and paused work before
   resuming any external activity.

After rehearsal, stop the working installation, take a new backup, advance to
the tested merge, run `rer install` and `rer setup` with the existing owner, then
start the app. Keep the pre-upgrade archive until you have checked the working
installation. To roll back after applying migrations, restore that archive in
an empty checkout at the recorded pre-upgrade commit. A source checkout alone
leaves the upgraded database schema and data in place.
