# Foundation operations

For a product that offers data move-in, sign in as the owner and use its import
screen. First step: open this path on the destination app:

```text
/app/import
```

Upload a supported source export, review the plan and its differences, then
approve that exact plan to apply it. Reconcile the result against native data;
use Undo from the same history when needed. Base's reference accepts people JSON
here, not installation `.rer` archives. Editions adopt this same door
with their own supported readers and native adapters.

This technical foundation has no product import screen or product data yet.
When adding data move-in, mount the shared door and build `/app/import` before
publishing that workflow; do not add a separate importer. Follow Base's
[door adoption guide](https://github.com/runeditrun/base/blob/main/modules/import-kit/src/door/ADOPTING.md).

Start a fresh copy with one line: `npx -y @runeditrun/rer dev just-every/run-stump`
(set up only: `npx -y @runeditrun/rer setup just-every/run-stump`; without
Node, `curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-stump`).
It clones, installs, sets up a local owner and starts the app; to start it again
later, run `cd run-stump && rer dev`. Run all other first-party operations
from the composed, runnable edition checkout with `rer`. The detailed flags and
effects are in `RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md`.

To install for a real owner instead, run the verbs yourself inside the checkout:

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Use the setup prompt instead of the owner-email flag when entering the real
mailbox. Open the printed `RER_OPEN` link to sign in as the owner. Development
and demo mail is silently suppressed. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

In dev and demo, invite a person and choose **Sign in as <name>** in operator
access or at `/signin`. The same one-click entry opens `/app` with their assigned
role. Each local browser profile first opens `RER_OPEN` for the checkout key
cookie. Mail is silently suppressed; there is no email-reading step.

```sh
rer verify
rer reset --yes
rer deploy
rer describe
```

To back up and restore this installation, use:

```sh
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
```

These commands save and restore a supported installation archive. They do not
use the reviewed import door or provide its plan, reconciliation and Undo.
Archive restore requires an empty destination and explicit confirmation. Use
the signed-in import door when bringing records in.

Use `rer describe` to inspect the checkout's actual
capabilities. `rer check --profile first-party` validates the
declared command contract; it does not run application journeys or contact a
provider.

## Local data and recovery

Setup and development use explicit owner identity and real local migrations.
Dev and preview use the same owner and canonical `.wrangler/state`. Local dev
sign-in uses the checkout’s private key; keep `RER_OPEN` private. Private
settings are kept in `.dev.vars` with mode 0600 and are not copied into build output.

Local export creates a private archive with an integrity receipt and explicit
exclusions. Stump's [archive policy](scripts/stump/archive-policy.mjs) defines
which records travel and which values are removed or reset. Archive import
validates and restores atomically into an empty destination. Use the original
owner email during setup after restore. Keep the adaptation's source revision
and private runtime configuration with your recovery plan. Follow the
[Stump recovery drill](docs/data.md) to test restore and a forward migration
in a separate checkout.

Preserve ambiguous state and applied migration history. Never place a remote
credential, owner secret or local resource ID in source. A schema change needs
a forward migration and verified transition/recovery.

## Deployment

For an existing hosted Stump, check [Hosted Worker recovery](#hosted-worker-recovery)
before upgrading or changing settings.

`rer deploy --dry-run` validates the real owner-account
deployment declaration and builds locally without provider requests. Real
deployment requires privately supplied `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN`, the declared owner/session/setup secrets, and a real
verified mail sender in `deploy.json`. Follow the owner-account deploy-kit
instructions under `node_modules/@runeditrun/rer/modules/deploy-kit`; account scope,
resource ownership, migrations, receipt and health checks are defined there.
Local validation does not prove hosted acceptance, provider delivery or remote
health.

## Hosted Worker recovery

This supersedes all earlier hosted put-back advice. Returning to v0.1.19
on the same D1 can reinstate stale secrets. Never use a pre-fix receipt
with opaque secrets for a return, even if nothing seems to have changed.
Installing a newer launcher cannot add missing proof.

1. Before upgrading and before every mutation, retry and restore, run
   `command -v rer` and `rer --version` in the actual job. Verify that a
   released launcher qualified for secret inheritance is first on PATH.
   Do not bypass it with the checkout pin. Record the serving Worker version
   ID and signed source before the supported forward update.
2. Use only supported recovery after a completed deployment. Match the
   receipt's current and previous source revisions and Worker version IDs
   to the signed sources, serving Worker and recorded predecessor. Require
   upload acknowledgement that this exact successor inherited every secret
   from that predecessor without replacement. Matching names prove nothing
   about the values.
3. On every attempt recheck the serving deployment, adjacent version history,
   unchanged settings and bindings, D1 identity and schema compatibility
   including applied migrations.

If any check is uncertain, stop even during an interrupted recovery.
Preserve the serving Worker, current settings, data, receipt, journal and
private backups. Refer privately to the deployment maintainer. Never switch
versions manually, detach resources or redeploy an old checkout.
