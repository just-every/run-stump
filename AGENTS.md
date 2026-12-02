# Agent instructions

Stump's owner opens `/app/import` or **Settings → Import** for Buffer,
Hootsuite, Sprout Social and Brand24. **Venues → Import a venue list** uses the
same reviewed import door. Review the plan and its differences, approve that
plan, reconcile the changes and use Undo from its history as needed.
Use [the recovery guide](docs/data.md) for installation `.rer` archives. Extend the
shared door for new sources using Base's
[door adoption guide](https://github.com/runeditrun/base/blob/main/modules/import-kit/src/door/ADOPTING.md).

## Stump's source

Stump's own code is under `src/stump/`. Read [src/stump/README.md](src/stump/README.md) before adding a tool, an action, a screen, a nav entry, a migration or an agent-surface entry: every action is declared once and runs through the person door (`/app/api/actions/<tool>`) and the MCP door (`/mcp`) alike.

For a business adaptation, start with [docs/adapt-stump.md](docs/adapt-stump.md).
It covers the edition-owned files, a separate business checkout with its own owner,
and a worked migration and team handover.

## Launch for review

When asked to launch, run or review this app, start it from the checkout root:

```sh
rer dev
```

- It installs and sets up a fresh checkout by itself and prints progress; a
  first launch can take several minutes. Give the shell tool at least 10
  minutes. If the tool times out, run the same `rer dev` again: it resumes.
- Never run install, setup, reset or deploy for this, and never ask for an
  email, port, password or answers file.
- If the runner cannot fetch the pinned tools, follow the npm registry fallback
  in [README.md](README.md#run-locally) and retry the same command.
- In a Linux container without a child-reaping init, use the child-reaper
  command in the same guide.
- Give the owner the `RER_READY` address and the `RER_OPEN` link, and ask
  nothing. `RER_OPEN` is a credential: share it only with the owner, in this
  chat.
- Stop the app with `rer dev --stop`. If a start is refused, the message names
  the cause and the next command: run that command.

Without `rer` on PATH, install it once with `npx -y @runeditrun/rer cli install`
or the installer script: `curl -fsSL https://runeditrun.com/install.sh | sh`.
For the current shell, run `export PATH="$HOME/.local/bin:$PATH"` after installing.

## Run it locally

Stump ships as a composed, runnable edition. To install for a
real owner instead of a review launch, run the verbs yourself from that
edition's checkout root. `rer` runs each verb with this checkout's own pinned
copy (the `@runeditrun/rer` package pinned in `package.json`).

```sh
rer install
rer setup --owner-email you@example.com
rer dev
```

Commands that run project work select the exact Node version declared by the
project. They use an exact matching installed runtime or a checksum-verified
copy cached at `~/.rer/node/node-vVERSION-PLATFORM-ARCH/`; when needed on
supported platforms, the runner retrieves the official Node release and checks
its SHA-256 against `SHASUMS256.txt`. It does not change global Node installations.
Set `RER_NODE_AUTO=0` to disable automatic selection. If selection is disabled
or acquisition fails, the command reports a repair invocation in this form:
`npm exec --yes --package=node@VERSION -- node SCRIPT VERB --cwd PROJECT`.
Help, check, describe, doctor and stop do not select or acquire Node.

After `RER_READY`, `dev` prints `RER_SIGNED_IN EMAIL` and `RER_OPEN URL`.
The runner warms the browser before printing that URL. Open it on this
computer and confirm the owner at `/setup`. Stump then opens its own setup
at `/app/setup`, where **Open Today** enters the workspace. Treat the line
as a credential.
`dev --as PERSONA` starts as a persona or signed out. Legacy `dev --login`
uses the same automatic sign-in. Until first-run completion is stored durably, app routes send the signed-in owner to `/setup`;
signed-out visitors sign in and return there. Once complete, `/setup` opens the
app or settings. Development and demo mail is silently suppressed.

The saved local port is used; a first setup saves the first free port from 8787. Explicit ports are decimal
integers from 1 through 65535 and must be free; a busy requested port fails
instead of silently moving. Only `127.0.0.1`, `localhost` and `::1` are allowed.
Dev applies the selected host and port to both the listener and runtime bindings;
readiness is bounded and failure stops the owned processes.

Missing non-interactive setup answers exit 3 and name the manifest fields.
Read `rer-setup.json` and pass a private, mode-0600 JSON object keyed by those
names using `rer setup --answers PATH --non-interactive`,
for example `{"OWNER_EMAIL":"owner@example.com"}`. Secret values stay in
private inputs and never go in command arguments. A setup rerun with the saved
owner and origin preserves the existing owner, data and exact private settings.
Conflicting saved identity or origin reports an actionable recovery path.
Review reset's exact removal inventory before confirmation. If data must be
kept, back up this installation first; restore that archive
only into an empty destination.

Queue waits report their reason and live position while the command waits. Package mode has no queue status command.

Use the setup prompt instead of `--owner-email` when entering the real owner
mailbox. Open the `RER_OPEN` URL printed by `dev` on this computer; the app opens
signed in as the owner, including with legacy `dev --login`. No external
email is sent in development or demo mode. Stop `dev` with
`rer dev --stop` or Ctrl-C, and stop `preview` with
`rer preview --stop` before build or verification.

In dev and demo, invite a person and choose **Sign in as <name>** in operator
access or at `/signin`. The same one-click entry opens `/app` with their assigned
role. Each local browser profile first opens `RER_OPEN` for the checkout key
cookie. Mail is silently suppressed; there is no email-reading step.

```sh
rer build
rer reset --yes
rer deploy
rer describe
```

Before a deploy, run the tests of the files you touched and `rer build`; add
`rer deploy --dry-run` to validate the real target. `rer verify` is the whole
suite and runs in CI, so do not run it locally before a deploy.

To back up and restore this installation, use:

```sh
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
```

These commands save and restore a supported installation archive. They do not
use the reviewed import door or provide its plan, reconciliation and Undo.
Archive restore requires an empty destination and explicit confirmation. Use
the signed-in import door when bringing records in.

Reset removes declared local data and settings. Archive restore requires an empty
destination and explicit confirmation. Read `RUN-LOCALLY.md` for supported
flags, private state, deployment inputs and remote limitations.

`pnpm typecheck` and `rer verify` (CI's whole suite) use checkout-local, gitignored
`.cache/typecheck.tsbuildinfo`; deleting it forces a full check, while
`rer build` builds the real Worker and assets.

## Work on this foundation

Choose and verify the edition UX before changing product functionality. Stump's
product domain lives under `src/stump/` and its scheduled work is wired in
`src/server.ts`. The Base foundation supplies owner and operator auth, D1 and
silent development mail suppression.

A change that ships or alters a contract clause updates that clause's row in
`CONTRACT.md`'s Status table in the same PR. Follow the contract standard in
`SEED-COMMAND-CONTRACT.md` under "Contract status". Keep acceptance text and
status only in `CONTRACT.md`; never hand-edit `ACCEPTANCE.md`,
`docs/CLAIMS.md` or the generated Status summary rows. Run
`node src/base/contract-docs.mjs write` after each contract edit, then run
`node src/base/contract-docs.mjs check` and `rer check`. CI runs the generator's
`check` command. Report Core done and full-target done together. Read
`src/base/CONTRACT-DOCS.md` for the format, provenance and generation commands.

Foundation initialization stamps the judged commit and date consistently in
the contract and generated documents. In an edition that carries the
edition-authoring tool and source lock, regenerate after contract edits before
running its lock command. Landers apply these commands in order; the lock line
applies when that tool and lock are present:

```text
Lander-Regenerate: node src/base/contract-docs.mjs write
Lander-Regenerate: node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock
```

When adding private HTTP routes or Start functions, reuse native sessions and
enforce authorization in every server function handler, including direct
transport calls; route guards alone are insufficient. Use server-only modules
and dynamic imports inside `createServerFn` handlers so secrets never enter the
client. Consult the pinned Base migration recipe and default-seed reference and
run equivalent direct unauthenticated transport checks.

A handler, registry or route table indexed by a request-derived name must use an own-property guard (`Object.hasOwn`) or a null-prototype/Map registry; inherited names (`constructor`, `__proto__`, `toString`) must answer 404/unknown.

Keep actual Queue and Cron handlers and named Worker exports in `src/server.ts`
when adding those capabilities. The dispatcher only selects HTTP ownership; it
does not authenticate or catch failures.

`setup` builds, applies declared migrations, prepares the explicit first
owner and stops its temporary Worker. `dev`
serves Vite HMR with the same auth and data. Some runners return after starting
a background server. When the launch says it is running in the background, use
`rer dev --stop` from that checkout. For a foreground launch, Ctrl-C also
stops it. Stop before build or verification.

`deploy --dry-run` validates and builds locally, then reads target secret bindings without provider writes. Real
owner-account deploy applies declared D1 migrations and checks health. Local
validation does not establish provider acceptance or remote health.

Read `ONBOARDING.md` before changing the edition-owned answer manifest, branding
or installer adapter. Keep `rer-setup.json` as the single setup manifest and
preserve the shared RER command path. The owner may change any source, core
schema, UI, framework or infrastructure. Preserve owner requirements and
applied migration history; choose any integration method and verify the result.
Roll useful implementations and tests into shared source where that supports
their maintenance.

Pinned reference: https://github.com/runeditrun/base/blob/2135c394939f4a737adabdc8003b0e667b31ac5a/TANSTACK-START-MIGRATION.md
Native-session/runtime evidence: https://github.com/runeditrun/base/tree/2135c394939f4a737adabdc8003b0e667b31ac5a/default-seed
