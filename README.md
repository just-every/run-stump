# Stump

Find where your customers gather, show up in your own voice, and see what it brings in.

An alternative to Hootsuite, Buffer and Brand24.

Stump is an earned-channels marketing desk: a register of the communities, newsletters, podcasts, directories and journalists where your customers already are, with each venue's rules; drafts written in a real person's voice; a hand-off queue for venues that ban automation, where the agent drafts and a named person posts; publishing to your own accounts; and a ledger of every post.

What works today:

- **Venues**: the register with each rule's source and read date, the routes those rules allow, members and gates, shared limits, and import from Markdown or CSV ([docs/import-venues.md](docs/import-venues.md)).
- **Brand**: products, claims with proof, banned and comparative claims, voice guides, and the claim check on every draft.
- **Compose**: one post with a variant per account, drafts from a changelog through your own AI provider (set it in Settings › Connections; [docs/ai-provider.md](docs/ai-provider.md)), scheduling and the queue.
- **Publishing** to Mastodon and Bluesky for real, and to X and LinkedIn with your own app keys, each post read back onto the **ledger** with UTM-tagged links.
- **Hand-offs** to the named member who posts by hand, started from a venue's page, with the posted link checked and recorded.
- **Listening** on Hacker News, feeds, Bluesky and Mastodon, ranked with reasons; the **inbox** on X; Orbit and Vane connections; Pause; export and erasure.
- **Agents** through one MCP door under your company's policy ([docs/agents.md](docs/agents.md)).

[CONTRACT.md](CONTRACT.md) is the target contract, with each clause's status; [docs/](docs/) is the guide a person reads.

## Run locally

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-stump
```

The one line installs `rer`, clones Stump into `./run-stump` and starts it ([docs/install.md](docs/install.md)). Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-stump` does the same. Later, run `cd run-stump && rer dev`.

It starts `main`. When adapting Stump, start from your existing checkout so you run the code you edit:

```sh
cd /path/to/run-stump
rer dev
```

`rer dev` installs the dependencies this revision locks, creates a local test owner on first run and keeps your local data on later runs. For a branch or tag you want to try separately, use `git clone --branch <branch or tag> https://github.com/just-every/run-stump run-stump-rc && cd run-stump-rc && rer dev`.

If your shell cannot find `rer`, run the following once, then retry `rer dev`:

```sh
npx -y @runeditrun/rer cli install
export PATH="$HOME/.local/bin:$PATH"
```

If `rer dev` cannot download the pinned pnpm or Node runtime, but npm can reach its configured registry, put both pinned tools on PATH for the entire command. From the checkout root, with an existing Node and npm:

```sh
stump_tools="$HOME/.rer/stump-tools"
npm install --prefix "$stump_tools" --no-save \
  "node@$(cat .node-version)" "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
export PATH="$stump_tools/node_modules/.bin:$HOME/.local/bin:$PATH"
rer dev
```

Keep that PATH for later commands in the same shell.

Open the private sign-in link printed by `rer`, on this computer. The installed `/` is Base's shared Lobby; finish first-run setup at `/setup`. `RER_SITE` names the separate static site (its homepage, `/run` and `/contract`), which `rer dev` serves beside the app; `rer build --site` writes it to its folder, and `rer deploy --site` publishes it on your Cloudflare account.

This checkout pins `@runeditrun/rer` **0.2.141**, Node **22.20.0** and pnpm **10.12.4**. Read [RUN-LOCALLY.md](RUN-LOCALLY.md), [OPERATIONS.md](OPERATIONS.md) and [SEED-COMMAND-CONTRACT.md](SEED-COMMAND-CONTRACT.md) for the verbs (`rer verify`, `rer reset --yes`, `rer deploy`, `rer describe`), data custody and deploy requirements. Local mail is suppressed. Private runtime state and credentials stay outside Git. MIT licensed.
