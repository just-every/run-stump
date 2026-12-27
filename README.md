# Stump

Show up where your customers already are, in your own voice, and keep every post on one record.

An alternative to Hootsuite, Buffer and Brand24.

Stump keeps your list of the communities, newsletters, podcasts, directories and journalists where your customers already are, with the rules you record for each venue. An agent can turn a release into a checked post, publish to an eligible account, verify what appeared and follow up under company policy. A named member gets the facts and the specific step that the venue reserves for them.

## Let your own agent in

You need no Business account and no mail set-up, and it works on a local copy too.

1. Start Stump: `curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-stump`. Open the private sign-in link it prints and confirm the owner account. You can leave **Set up Stump** blank for now and choose **Open Today**. For a deployed Stump, sign in at its address.
2. Open **Settings › Agents** and answer each kind of action. **Allow** for Everyday work and **Ask first** for the rest lets an agent read and draft, and brings everything it would send to you. Until all ten have an answer, agents are refused.
3. Choose **Let your own agent in** (`/agents/keys`). Name the agent, choose **Look only** or **Look and work** and for how many days, and make the key. It is shown once: use it, then choose **I have saved it**.
4. On the computer where your agent runs, paste the command the page shows. For Claude Code it reads `claude mcp add --scope user --transport http stump <your address>/mcp --header "Authorization: Bearer <key>"`. The page also has the lines for Codex. Then start a new session and ask your agent what waits in Stump.

Look only reads and changes nothing. Look and work also drafts, plans and sends, as your answers allow; what must wait for your yes is under **Settings › Agents**, in **Waiting for you**, and your agent can list it with its link. One key is enough for one agent. To keep two in the same agent, give the second another name than `stump` in the command. The keys page shows when each key was last used and stops it at once. The address of a local copy, `http://127.0.0.1:…`, works only on that computer and only while Stump runs. More in [docs/agents.md](docs/agents.md).

## What works today

- **Venues**: the register with each rule's source and read date, the routes those rules allow, members and gates, shared limits, and import from Markdown or CSV ([docs/import-venues.md](docs/import-venues.md)).
- **Brand**: products, claims with proof, banned and comparative claims, voice guides, and the claim check on every draft.
- **[Compose](docs/compose.md)**: one post with a variant per account, drafts from a changelog through your own AI provider (set it in Settings › Connections; [docs/ai-provider.md](docs/ai-provider.md)), scheduling and the queue.
- **Publishing** to Bluesky and to servers that speak Mastodon's API, and to X, LinkedIn, Facebook Pages and Instagram with your own app keys, each post kept on the **ledger**, read back where the network allows it, with UTM tags on links to your own site. Mastodon's own servers and the real Facebook and Instagram have not been tried yet: check your first post there yourself.
- **Mail when a post needs you**: the people who can act hear once of a post that was refused, not confirmed or held, of an account to connect again and of a yes that is due, and nothing during Pause ([docs/notices.md](docs/notices.md)). Without mail set up, Today and your agent say it. After you connect the account again, one press or one yes puts back the held posts nobody has changed, up to 20 at a time. On X and LinkedIn, look first whether somebody put one up by hand: Stump does not read them there.
- **Hand-offs** with the exact target, checked material and the sourced reason a step belongs to a member. Stump checks and records the result through a permitted read.
- **Imports** bring published X posts and results from [Hootsuite](docs/switch-from-hootsuite.md), published posts and results from [Sprout Social](docs/switch-from-sprout-social.md), channels and posts from [Buffer](docs/switch-from-buffer.md), findings from [Brand24](docs/switch-from-brand24.md) or, through your agent, [Metricool, Later and any other tool](docs/switch-from-metricool.md).
- **Listening** on Hacker News, feeds, Bluesky, Mastodon and public Discourse forums, ranked with reasons; the **inbox** on Bluesky, X, Facebook and Instagram; Orbit and Vane connections; Pause; export and erasure.
- **Agents** through one MCP door under your company's policy ([docs/agents.md](docs/agents.md)).

[CONTRACT.md](CONTRACT.md) is the target contract, with each clause's status; [docs/](docs/) is the guide a person reads.

## Run locally

From your current Stump checkout, start that revision:

```sh
rer dev
```

For a fresh clone of the published seed:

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

In a Linux container whose PID 1 does not reap orphaned processes, setup can
claim the owner and then report `Your application is running locally failed
(Error).` Run RER under the supplied Python 3 child reaper and retry:

```sh
python3 scripts/reap-local.py rer dev
```

If the launch keeps the terminal open, Ctrl-C stops the app. If it prints
“The server keeps running in the background” and returns to your prompt, run
`rer dev --stop` from the same checkout. Use the same child-reaper prefix. If the pinned runner reports a
`SyntaxError` during stop, repeat the stop command to confirm shutdown. Use the
prefix for `rer build` and `rer verify` in this container too. If you control
how the container is started, its usual init process serves the same purpose.

Wait for `RER_READY` and the private sign-in link. On first launch the runner
may download headless Chromium and warm up the first page before it prints
them. Open the sign-in link on this computer and let it finish signing you in.
If `/setup` asks you to review the local owner, check the confirmation box and
choose **Finish setup**. Stump then opens its app setup screen, where you can
choose **Open Today** to start working.

To [prepare a draft by hand](docs/compose.md), open **Compose**, select **Bluesky · no account yet**, enter your text and choose **Save draft**. Add a [claim with proof in Settings → Brand](docs/brand.md) and select that product on the draft to check the claim. Drafting from a URL alone needs a configured AI provider. Publishing needs a connected account.

To [pick up another editor’s unsent draft](docs/compose.md#hand-over-an-unsent-draft), open **Compose → Drafts**. Open **Earlier change requests** to see why a reviewer returned each revision. Compare the words, talking points and comments on that revision with the current draft before restoring anything.

The installed `/` serves the company home after setup with company answers.
Other installations serve Base's shared Lobby. `RER_SITE` names the separate static
site with its homepage, `/run` and `/contract`. `rer dev` serves it beside the
app, `rer build --site` writes it to its folder, and `rer deploy --site`
publishes it on your Cloudflare account.

This checkout declares its rer, Node and pnpm versions in `package.json` and `.node-version`. Read [RUN-LOCALLY.md](RUN-LOCALLY.md), [OPERATIONS.md](OPERATIONS.md) and [SEED-COMMAND-CONTRACT.md](SEED-COMMAND-CONTRACT.md) for the verbs (`rer verify`, `rer reset --yes`, `rer deploy`, `rer describe`), data custody and deploy requirements. Local mail is suppressed. Private runtime state and credentials stay outside Git. MIT licensed.

## Publish a release and follow up

Open **Today** after signing in. Connect an eligible account in **Settings → Accounts**, record the venue and its posting rules, and connect a public changelog in **Settings → Connections**. With company policy in place, ask your agent to take one release through publication and follow-up. Give it the product, account and intended destination. Stump checks the draft against the current claims and venue rules, and the ledger records what the network confirms.

On Bluesky, open **Inbox**, choose the published post and check for replies. The original post and the verified response link back to the ledger. An agent can do this under the same policy. Use **Pause** to stop outgoing work.

If the venue reserves a step for a named member, the agent prepares the facts and opens the hand-off for that person. On Hacker News the author writes and publishes their own words. The agent can verify the resulting link. If a send is uncertain, reconcile the existing attempt before asking Stump to send again.

## Adapt Stump to your business

For setup from an agent’s company answers, see the [company setup guide](docs/adapt-stump.md#set-up-from-company-answers).

Use the [adaptation guide](docs/adapt-stump.md) to set the app name and color, organize the venue register around a category your team uses, and choose how app hand-offs lapse. The [Fernleaf Field Services example](examples/fernleaf-field-services/README.md) shows all three in a Portland landscaping company's outreach desk.

The [Juniper Legal example](examples/juniper-legal/) adapts Listening for a
legal practice. Its [guide](ADAPTING.md) follows a category field through the
app, MCP and CSV, then rehearses an upgrade with existing data.

The [Kettle & Crumb runbook](examples/kettle-and-crumb/RUNBOOK.md) follows an
Auckland bakery from a fresh owner installation through importing Hootsuite
history and 40 partner café bulletins, assigning shifts and checking the handover.
