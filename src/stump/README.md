# Stump's domain source

Everything Stump adds to the Base foundation lives here. `CONTRACT.md` is the
target; `src/modules/` and `src/base/` are recorded Base copies (`base-copies.json`)
and are never edited in place.

For a business adaptation, start with [the adaptation guide](../../docs/adapt-stump.md).
`profile.json` supplies the venue copy, optional venue category and hand-off
default. `profile.ts` reads this configuration in the Worker and the app.

| Folder | Holds |
| --- | --- |
| `actions/` | The one action runner both doors use (`runner.ts`), the tool and context types (`types.ts`), and the refusal hook (`refusals.ts`). |
| `tools/` | Tool definitions, one file per area (`stump.<area>.<verb>` lives in `tools/<area>.ts`), listed in `tools/index.ts`. |
| `agent-door/` | The Base agent door adapter (`index.ts`), the agent credentials a person issues (`credentials.ts`), and the owner's agent-policy answers, kept as each is given until every kind has one and the whole policy goes to Base (`policy-answers.ts`). |
| `http/` | The person door under `/app/api` and the `/app` document gate. |
| `people/` | Roles, connections, invitations and the person behind a session. |
| `items/` | The item state machine (`state.ts`) and the Pause fence. |
| `signoff/` | Company account sign-off paths, review of one revision in Compose, and the scheduling and publishing checks. |
| `publish/` | The scheduler tick, scheduling checks, queue slots and one publisher per network (Bluesky, Mastodon, X, LinkedIn, Facebook Pages, Instagram). |
| `notices/` | What needs a person: the one list of failed, unconfirmed and held posts, accounts to connect again and requests waiting for a yes (`matters.ts`), its words (`words.ts`, `unconfirmed.ts`), when Pause or a Business Stop keeps it quiet (`quiet.ts`), the mail to the people who can act, once each (`send.ts`), and what the tool and Today read (`list.ts`). |
| `accounts/` | Connected accounts and the company's network apps: consent, sealed credentials (`seal.ts`), refresh and disconnect. |
| `ledger/` | Reading, searching, correcting and exporting ledger entries (`query.ts`, `correct.ts`, `csv.ts`); `record.ts` is the one writer of `stump_ledger` and `stump_ledger_versions`. |
| `links/` | The company's link rules and `tagOwnLinks`, the one function that puts UTM tags on its own links. |
| `inbox/` | The inbox: reading a connected X account's mentions and replies once each at the company's read price (`poll.ts`), the records both doors answer (`store.ts`), replies to people who engaged first (`reply.ts`), and assignments, labels and queue states (`triage.ts`). |
| `stack/` | Connections to Orbit and Vane (secrets sealed), offers, signed sends, and `annotateLedgerEntry` for the posting path. |
| `net/` | `stumpFetch`, the one outbound fetch every network call uses: every address it is given or redirected to must be on the public web (`address.ts`) before anything is sent, a write never follows a redirect, and every answer is capped in size; in a local runtime only a loopback service the person named (`named`) is exempt. `scripts/stump/test-network.mjs` is a test Bluesky and release feed to point `STUMP_NETWORK_EDGE` at ([docs/test-network.md](../../docs/test-network.md)). `publicFetch` on top of it for reads whose address a person, an agent or a feed chooses, with no exemption. |
| `imports/` | What can be imported (`sources.ts`) and its two doors: the owner's screen (`door.ts`) and the `stump.data.import` tool (`agent.ts`, writing whole batches with `bulk.ts`). Both plan and undo through `review.ts`. What a later Buffer or posts file leaves out of a past post stays (`earlier-posts.ts`). The approval of an agent's import says which saved figures change (`changed-figures.ts`), and every change of a plan that waits is read from `pending.ts`. Buffer brings in accounts, queue slots, ledger entries and paused items. Hootsuite brings X Post performance reports into the ledger and Inbox CSVs into the owner's Inbox history. |
| `data/` | Erasure of a person (`erase.ts`; a post deleted at its network reads removed, `removal.ts`) and the draft check run again after an import or erasure (`recheck.ts`); `rer export` and `rer import` follow `scripts/stump/archive-policy.mjs`. |
| `watches/` | Watches: source polling with per-source state, screening (with the company's one author block list, `blocks.ts`) and ranking reads of findings, immediate alerts to Slack and a signed webhook with replay (credentials sealed in `seal.ts`), and the scheduled event's `pollDueWatches`. |
| `today/` | The Today screen at `/app`: what needs the signed-in person today (hand-offs due, what is held and why, what goes out today, threads worth answering, recent results and the week's counts), read only through existing actions (`sections.ts` shapes them, `TodayPage.tsx` draws them). |
| `lib/<name>/` | Pure leaf libraries written by library lanes. A library imports nothing outside its folder. |
| `ui/` | The signed-in app's shell, navigation, tokens and small shared components. |

## How a request runs

Every action is declared once, in a `StumpTool`, and runs through one path:

- The person door: `GET /app/api/actions` lists the tools the signed-in person may run; `POST /app/api/actions/<tool>` runs one with the session cookie and the exact `Origin`, answering `{result}` or 4xx `{code, ...fields}`.
- The MCP door: `POST /mcp` (Base `modules/agent-door`) runs the same definition through the company policy, approvals, idempotency, Pause and audit. An agent acts for its person with exactly that person's role, re-read on every call.

`resolveAction` applies the same checks in the same order for both doors: refused acts (`act_refused` with `rule` and `source`), unknown actions, the person's role, the action's argument schema. A banned act asked for by name (`like`, `repost`, ...) answers `act_refused`, never an unknown-action error.

## Adding to Stump

- **A tool.** Create or extend `tools/<area>.ts` exporting `<area>Tools: StumpTool[]`, add one line to `tools/index.ts`, and one entry to `agent-surface.json` (`tools`, plus a `journey` step expecting each class the tool declares). Use the name and classes from the Agent surface table in `CONTRACT.md` and the scope `stump:<area>`.
- **An action.** Add it to the tool's `actions`: `roles` (from `people/roles.ts`), `properties` and `required` (an argument shared by two actions must be declared identically, or the Worker refuses to start), `read: true` when it changes nothing, `classify` computed from records and never from argument text (D-7), `summary` for approvers, `authority` for access and security actions, `revision` when it takes `expected_revision`, and `run`.
- **A product refusal.** Call `refuseAct(ctx, tool, action, {rule, source})` from `classify`, so it happens before any policy decision and is recorded in `stump_refusals`. Use `refuse(code, fields)` for every other refusal; never invent a code the contract or Base already names.
- **A screen.** Add `src/routes/app.<area>.tsx` (or `app.settings.<area>.tsx`) calling `runAction` from `ui/api.ts`; wrap each page section in `HydrationUnit`; use the `st-*` classes and `--stump-*` tokens in `ui/styles.ts` (add tokens there, never colours in a screen). Commit the regenerated `src/routeTree.gen.ts`; on a merge conflict, regenerate it.
- **A nav entry.** One line in `ui/nav.ts`, in `work` for daily work or `settings` for configuration, only together with the screen it opens.
- **A migration.** Add `migrations/core/NNNN_stump_<area>_<what>.sql`, never editing an applied one. Each lane takes numbers from its own block so parallel lanes never collide: spine 0017-0099, venues and hand-offs 0100-0199, brand, drafts and refusals 0200-0299, publishing and scheduling 0300-0399, watches 0400-0499, ledger, inbox and stack 0500-0599, export and erasure 0600-0699. After v0.1.0 lands, take the next number above the highest.
- **A network call.** Use `stumpFetch(env)` from `net/fetch.ts`. Nothing calls `fetch` to a network directly, so `STUMP_NETWORK_EDGE` (`.dev.vars`, local runtimes only) can route every request to a fake, and every address is checked. Pass `named` only with the service the person named themselves (an instance, a Bluesky server, the AI provider, a sibling seed, a webhook), so a local runtime can reach it on loopback. A read whose address comes from a person, an agent, an import or someone else's feed uses `publicFetch(env)`. A service a person names is checked when it is saved too (`assertNamedService`).
- **A request body.** Read it through `http/body.ts` with a cap a little above the largest input the route takes; nothing reads a whole body unbounded.
- **A publisher.** Implement `Publisher` from `publish/types.ts` and add one line to `publish/publishers.ts`. The scheduler tick claims due items no Pause covers and records the outcome; `posted` needs the network's own id and URL read back (D-5).
- **An item state change.** Use `moveItem` from `items/state.ts`, which checks the allowed move and records history. A schedule while a Pause covers the account goes to `paused` (`pauseFor`).

## Tests

Through public doors only, under the seed's 200-test cap, aiming far lower.
Stop `rer dev`, then run `rer build` before running `node --test tests/stump/<area>.test.mjs`.
`tests/stump/instance.mjs` serves the built Worker in Miniflare against a fresh
D1 database with every migration applied. It exercises the app's real sign-in
and action routes. Run all seed checks with `rer verify`.
