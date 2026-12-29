A venue is any place the company could show up: a subreddit, a forum, a Slack or Discord community, a newsletter, a podcast, a directory, a publication or a journalist. Stump keeps each one with its rules, and reads those rules before every post.

## What a venue holds

- Its kind, name, URL, platform and audience, and the products it fits.
- Its status: candidate, join first, ready, editorial, paid, hold or excluded.
- Its priority, why it matters and what its readers get. Its kind reads with its platform: a Mastodon instance or an X community is a forum on that platform.
- How to post there, and what it requires: karma, account age, membership or a price.
- The members of your team who belong there, with their handles.
- An optional category, if your installation configures one (for example, a service area or crew territory).

A second venue with the same address is refused, naming the first. An excluded venue keeps its reason and an alternative, so nobody proposes it again.

## Revisit a venue decision

Search **Venues** by name, address or category. Match the full address, including
the path. Record a choice in **Edit venue → Why it matters**, or give a reason
when you **Override fit** for a specific product.

**Export shown venues as CSV** downloads the rows in view. Narrow the view to
export additional groups. In the original installation, open `venue_path` for
the matching `id` and URL. Check **Why it fits** when `why_on_file` is yes and
look under **Products** for the override reasons. `fit_override_count` counts
the linked products with a manual score at the time of export.
The CSV’s `reason` is reserved for exclusions.

Compare `venue_revision` and `self_promotion_at_export` with the current venue
and **Rules**. Check the source and read date. Under **Items aimed here**, open
**Recent rule changes** on the draft, then open that draft by ID to check its
words, revision and tone review. A draft can change independently of the venue
revision. Keep banned promotion on hold even if the directory status says
ready or a product has a high fit. The snapshot grants no permission.
[Reimport](/docs/import-venues) cannot restore the evidence.

## Product fit

Choose the products a venue serves when you add or edit it. The register sorts by priority, then by fit for the product in the filter. With the filter set to **Any product**, it uses the highest fit among each venue's linked products. Equal scores keep venues in name order.

Open a venue's **Products** section for the four scores and their weighted contributions.

| Factor | How Stump scores it |
| --- | --- |
| Audience match | The percentage of distinct words in the product's audience that also occur in the venue's audience. Common connecting words are skipped. A missing audience scores zero. |
| Allowed posting route | 100 for publishing, 70 for handing off with a draft, 40 for handing off with a brief, and zero when the rules close every posting route. |
| Past reception | The percentage of this product's posted or removed ledger entries at the venue that remain posted. With no such entries the score is 50. |
| Recent findings | 20 points per distinct finding at the venue from the last 30 days, up to 100. The finding must match a watch linked to the product or match the product's or a competitor's name on an unlinked watch. The finding's address is matched to the most specific recorded venue, including the board identified by its URL parameters. Dismissed findings and findings by blocked authors are excluded. |

The factors start at equal weight. Editors can use **Fit weights** on the register to adjust the company's weights for all products. A factor's contribution is its score times its share of the total weight. An editor can also override one product's score at a venue with a reason. The breakdown continues to show the current computed fit, and clearing the override restores that score and order.

The person API and MCP expose the same ranking under `products[].ranking` on `stump.venues.manage` list and get. `stump.venues.fit` exposes `weights`, `set_weights`, `set_override` and `clear_override`.

## Shared draft turns

Open **Routes → Set a limit** (or **Change limit**) on the venue. Set **Posts** and **Per**, then **Save limit**. One post per week gives all products together one turn each Monday–Sunday in UTC. In **Products**, **Plan draft turns** opens the [draft sheet and rotation](/docs/compose#plan-a-week-of-drafts). A chosen draft takes a turn only in the plan.

## Rules, each with its source

Every rule is a field with the URL it came from and the date it was read:

| Rule | What it says |
| --- | --- |
| Posting | Software may post from the company's account, or only a real member may |
| AI text | Allowed, allowed with disclosure, or banned |
| Self-promotion | Allowed, limited to a thread, a day or a ratio, or banned |
| Links | Allowed or not |
| Disclosure line | The line the venue asks for |
| Gates | Karma, account age or approval |

A rule is sourced only with both its source page and the date you read it. A rule with either missing reads as unsourced, and the rule editor says which half is missing. In the editor, choose the rule's value first; its source and date save with it as you type.

A venue with no posting rule on record holds a draft for a connected account until someone reads its rules and records who may post. That hold does not mean the venue keeps posting for its members.

An agent reads a public rules page with `stump.venues.rules` `check_page` and gets its text, before or after a rule cites it. Reading a page records no rule: the agent sets each one with its source and read date.

## Discord servers

Discord message links look like `https://discord.com/channels/<server id>/<channel id>/<message id>`. To record a hand-off's link at a Discord venue, Stump needs the server: record the venue by a `https://discord.com/channels/<server id>` address, or keep its invite link (`discord.gg/…`) as the address and set **Server** to the server id (the first number in any message link from it). A message link from another server is refused, naming the venue.

## Routes

From the rules, Stump works out how a post may reach the venue:

- **Publish** from a connected account, where the venue allows it.
- **Hand off with a draft** to a named member, where the venue keeps posting for its members.
- **Hand off with a brief**, with the facts and no generated text, where the venue bans AI-written text.
- **Pitch** to the editor or host, for newsletters, podcasts, publications and journalists. The venue list and the venue's page both show it, and the editor or host decides what runs. You send the pitch from your own mail; an agent can draft it with `stump.drafts.write` (`format: "pitch"`, with a subject) to a journalist, publication or podcast record. The app has no screen for writing a pitch yet. Where members post at the venue too, its hand-off routes stay open beside Pitch.

At a member venue, choose **Hand off** in **Routes**. Under **Saved drafts**, match the member, product, revision and draft ID to [Compose](/docs/compose). Check the words and attachments. An existing hand-off opens from the same item. **New draft or brief** starts separate work, even if you paste identical words.

Text found in a thread or an imported file never changes a rule or a route.

## Bring your list

Already keep a list? [Import it](/docs/import-venues) from Markdown or CSV.

## Review changes to venue rules

Open a venue and look under **Rules → Rule page checks**. Stump checks recorded
source pages every 24 hours by default and warns when a rule's read date is more
than 30 days old. An owner or admin can change both intervals in **Company
rule-check schedule**. An editor can also choose **Check now** on a source page.

The first successful check saves a baseline. When the page text changes,
the review shows the before and after text and names the person who added the
venue. If a page changes several times, review those changes in order. Edit any
affected rules and choose **Confirm review**. Confirming the latest change
updates the read date of saved rules that cite that page. Failed checks show up
beside the source and keep the last successful snapshot.

Compose shows stale rules, failed checks and open changes before a draft is
marked ready. The author can open the venue from the warning or explicitly
mark the draft ready with the warnings.
