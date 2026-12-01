Every link to your own sites in a post carries UTM tags, so you can see which posts brought visits and signups.

## Tags

Stump tags links to the company's own domains only, never links to other people's sites:

| Tag | Value |
| --- | --- |
| Source | The network or the venue |
| Medium | Social, community, referral, email or press |
| Campaign | The post's campaign |
| Content | The post: its id, or the hand-off's short id for a hand-off |

You set your own domains and naming rules once.

## Branded short links

In **Settings › Connections**, use **Try a link** to add UTM tags or bring a URL you’ve already tagged. Under **Branded short links**, paste the tagged destination and choose **Shorten URL**. Owners, admins and editors can copy the resulting `/s/` link on the installation’s domain and share it wherever the tagged destination would go.

Use **Edit destination and view history** to change where the same short link goes. The next click uses the new address, and the panel keeps the earlier destinations. **Refresh totals** shows the latest counts for clicks and known preview bots, including X, Slack and LinkedIn. Stump keeps aggregate counts and the redirect sets no cookies.

## Signups by post

Count them where your analytics reads UTM tags: `utm_content` names the post, `utm_campaign` its campaign and `utm_source` where it went. Each [ledger](/docs/ledger) entry and its CSV row carry the same `utm_content`, so a row of signups joins to the post that brought them. Connect [Vane](/docs/stack) and each post's signups show there: Vane's attribution counts them by the post's `utm_content`, and each post is marked on its day with its link.
