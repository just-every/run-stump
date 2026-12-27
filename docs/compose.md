Write a post once and Stump opens a variant for each account you pick, side by side. Each variant counts its text the way its network does and is checked against its network's limits and its venue's rules.

Variants open for connected accounts ([Accounts](/docs/accounts)). A network with no account connected yet still takes a draft: pick it under **Accounts** ("Bluesky · no account yet") and **Save draft**. The draft is checked and reviewed like any other, and once its account is connected you choose it under **Post from** and schedule.

## Plan a week of drafts

Open **Draft plan** in Compose or Calendar. From a venue, use **Plan draft turns**. A date here is the earliest day you want a draft to take a turn. It stays a draft. A choice only counts in this plan and reserves no publishing time.

For a post you already saved without an account, open it in Compose and choose **Plan this draft**. To bring several in together, open **Add drafts from CSV**. Paste or choose a file with up to 100 rows. Use the product names from [Brand](/docs/brand) and the names in [Venues](/docs/venues).

```csv
ref,product,venue,network,time,text,flair,note
blue-01,Blue Ink,Print Club,bluesky,2030-06-04 10:00,"Our proof, in blue.",Studio,Wait for the binding
reed-01,Reed Fold,Print Club,bluesky,2030-06-04,Inside the folding workshop.,Studio,Use the square cover
```

Include `product`, `venue`, `network`, `time` and `text`. Use UTC dates as YYYY-MM-DD with an optional HH:mm. Networks are `bluesky`, `x`, `linkedin`, `mastodon`, `facebook` and `instagram`. A `link` goes into the counted text. A `thread_url` identifies the venue’s thread and stays out of the copy. You can also include `campaign`, `flair`, `note` and a unique `ref` for each contribution. Leave out accounts and media.

1. **Preview rows** checks without saving. Look for wrong days, missing flair, links and length problems. Use **Edit line** to correct the sheet and preview again. If a product, venue or draft changes in the meantime, review the new preview before saving.
2. Save the new drafts that passed. Repeating the original row keeps the saved revision, even after an edit. A changed row with the same `ref` is a conflict. Open the saved draft to revise it. Without a reference, a changed row can be a new contribution. A row whose draft was discarded or is no longer a draft can preview as new, but saving it is refused. To bring it back, use a new `ref` and change its note, date or text.
3. Read **Next draft** at the venue. The earliest eligible draft starts. When drafts compete for a turn, products rotate in name order after the last choice. Products without an eligible draft wait. With one shared turn a week, choosing Reed Fold first moves Blue Ink’s suggestion to 11 June. Weeks start on Monday. Use **Choose instead** to change the order or **Release turn** to undo a choice. Reopening shows the first unresolved turn. A date passing never advances the rotation on its own.
4. When a launch slips, **Edit plan**, change the preferred date and leave a note. **Save and recheck** releases any choice on that draft. **Last venue check and decisions** shows the previous decisions and the rules on the last check. Compare changed rules, check written instructions and templates yourself, and recheck drafts marked **Review** before choosing again.

## One post, six networks

1. Write the master post.
2. Pick the accounts: Bluesky, X, LinkedIn, Mastodon, Facebook Page and Instagram accounts the company or you own.
3. Choose the product it is for (with one product, that one), and, where you keep venues on that network, the venue each account's variant goes to, such as your Mastodon instance. The venue's rules then apply to the variant, and the ledger files the post under that venue and product. A venue whose rules let only members post is shown but cannot be picked. Once the variants are open, the product and each variant's venue stay above them, so you can change either before scheduling: the variant's checks run again for its new venue and product.
4. Edit any variant on its own. Changing the master updates the variants nobody has edited, and marks the edited ones.
5. Schedule them all with one press, at the time you pick, or add each to its account's queue. The queue needs posting days and times first: set them in **Settings › Publishing**. On a phone, Compose has no queue button. The page then shows the exact text each account sends, its links with their [tags](/docs/links), and once posted, the text the network read back.

A variant that fails a check holds alone, naming the check, and the rest go ahead.

## Counting

| Network | Counted as | Limit |
| --- | --- | --- |
| Bluesky | Graphemes | 300 |
| X | Weighted characters | 280, or the account's longer limit |
| LinkedIn | Characters | 3,000 |
| Mastodon | Characters | The instance's own limit |
| Facebook Page | Characters | 63,206 |
| Instagram | Characters | 2,200, with at least one JPEG picture |

A post over its network's limit is held until you shorten it. An agent can write a thread instead, which Stump splits at sentence boundaries.

Compose has no picture upload. Attach the picture to an idea in **Ideas** and create the draft from it, or ask your agent to attach it. The full table of limits and prices is in [Networks](/docs/networks).

## Drafts waiting

With nothing open, Compose lists the drafts not yet scheduled, newest first, each with who wrote it ("Release agent for Dana Reyes"), the networks it goes to and its state. A draft an agent wrote for you lands here; open it to read, edit, check and schedule it. A draft that names no account yet asks which account it goes out from, then schedules or queues like any other. An item on a venue's page opens the same way, or its brief when it belongs to a hand-off.

## Drafts from a source

Point Stump at a changelog entry, a docs page or any URL, and it drafts posts for the accounts and venues you pick, through [your own AI provider](/docs/ai-provider). Each draft links its source and the claims it used. No provider yet? [A model on your own computer](/docs/ai-provider#a-model-on-your-own-computer) works too.

An owner or admin can add a public RSS or Atom feed in **Settings › Connections › Changelog feeds**. A changelog web page works too when it links to its own feed; one that does not is refused with the reason, and nothing is saved. GitHub releases have a feed at `github.com/OWNER/REPO/releases.atom`. Stump checks connected feeds automatically, and **Refresh feed** checks one now. In **Compose**, choose a **Changelog release**: the list shows each release's date, and the release's notes show under it to write from. Write your own post or leave the text blank to draft from the stored release using your AI provider. If the release's title, text or link changes, Compose marks drafts based on the earlier version with **Source changed**.

## Checks before a post moves on

- **Claims.** Every factual product claim must match a current claim with its proof. See [Brand and claims](/docs/brand).
- **Disclosure.** Where a connection to the company needs saying, it is said. See [Disclosure](/docs/disclosure).
- **Near-duplicates.** A post that nearly repeats one posted or queued elsewhere is held with links to its matches until it is rewritten. A post that was [taken down](/docs/ledger#corrections) no longer counts: save its correction again and the hold clears. Posts less than 30 days apart count; once a post has a time, the days are counted from then, so the same words can come round again further away. An owner, admin or editor can set another window through the agent door with `stump.drafts.check` `set_duplicate_window`.

## Revisions

Every save makes a revision. What publishes is always one exact revision.

So any change to a scheduled post, its text, a picture, an alt text, its venue or its product, takes it off the schedule and back to draft. It will not go out until you schedule it again. Compose says so when it saves, with the time the post had. A post that needed sign-off needs it again.
