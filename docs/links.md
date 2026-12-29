Name your own sites under **Settings › Connections › Link tags**, and every link to them in a post carries UTM tags, so your analytics can tell which post brought a visit or a signup.

## Tags

Stump tags links to the company's own domains only, never links to other people's sites:

| Tag | Value |
| --- | --- |
| Source | The network or the venue |
| Medium | Social, community, referral, email or press |
| Campaign | The post's campaign |
| Content | The creative’s public label, or the hand-off’s short ID |

You set your own domains and naming rules once. An address in an Instagram caption or comment cannot be tapped, so it goes out as you wrote it, without tags.

## Branded short links

In **Settings › Connections**, use **Try a link** to see the UTM tags. It labels every link `preview`, so put your own `utm_content` in its place before you shorten one. Under **Branded short links**, paste the tagged destination and choose **Shorten URL**. Owners, admins and editors can copy the resulting `/s/` link on the installation’s domain and share it wherever the tagged destination would go.

Use **Edit destination and view history** to change where the same short link goes. The next click uses the new address, and the panel keeps the earlier destinations. **Refresh totals** shows the latest counts for clicks and known preview bots, including X, Slack and LinkedIn. Stump keeps aggregate counts and the redirect sets no cookies.

The draft check an agent runs says beforehand whether a post's links can be counted (`link_results`). A direct link needs Vane Stats. A short link counts its own clicks. Each post needs its own: one made for another post cannot tell the two apart. Neither can be added to a post that is already out. A short link opens at the address Stump runs on, so one made on a Stump that runs on your own computer is dead for everyone else. The check and the new link both carry a `warning` then. Shortening a link to your product does not remove the need for a [disclosure](/docs/disclosure).

## Signups by post

New drafts receive a random lowercase label independent of the author, copy and item ID. It stays with the item through edits and retries. Earlier items retain their original tag. A URL that already has a content tag keeps it. Create a fresh tagged destination and short code for each creative you want to measure separately.

The [ledger](/docs/ledger) and CSV show the assigned label. Follow the [agent guide](/docs/agents) to verify the labels actually published and check for reuse before joining analytics. Short links keep their history even after the destination changes.

## Count signups without connecting

An agent with access to both tools can match labels without connecting them.

1. List what went out with `stump.ledger.search` and `campaign`. The entry and CSV give the assigned `utm_content`. [Check the tag in the recorded links](/docs/agents#check-a-directory-listing) and earlier uses before matching. A permalink alone cannot verify the tag.
2. Read visits and signups by `utm_content` in the site's analytics. In Vane, call `vane.stats.query` with `dimension: "utm_content"`, `metrics: ["visits"]` and `imported: "off"`, then again with `filters: ["goal:is:signup"]` and your own goal name in place of `signup`.
3. Match each verified label once. A missing row leaves the count unknown. Keep visits for a reused label together, even if only one listing carries it today. A goal visit does not identify a unique signup or a payment.

Clicks and visits differ for ordinary reasons:

- A blocked tracker or refused consent leaves a click with no visit. Several clicks in one visit count as one visit.
- Previews are counted apart from clicks. Direct links have no click count in Stump.
- Someone who comes back later without the link starts an untagged visit, so that signup has no post.
- Stump's posting weeks are in UTC. Analytics dates usually follow the site's time zone.

Leave dates and long numbers out of campaign names. Vane drops a tag value with seven or more digits and dashes in a row, such as `week-2026-12-07`, because it could be a phone number. The content label still joins.
