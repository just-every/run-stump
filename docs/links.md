Every link to your own sites in a post carries UTM tags, so you can see which posts brought visits and signups.

## Tags

In posts, Stump adds UTM tags to links on the company's own domains.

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

## Link-in-bio pages

In **Settings › Connections › Link-in-bio pages**, select a company account and enter a header. Add links to the company domains configured under **Link tags** and paste public post URLs into **Featured posts**. Use **Move up** and **Move down** to set the order in each section.

Publish now or schedule the whole page in the time zone shown in the form. The current page stays live until the scheduled change takes effect. The published page uses the account’s network as its UTM source and the published medium in **Link tags**. **Refresh page status and totals** shows its clicks and preview bot hits.

## Signups by post

Count them where your analytics reads UTM tags: `utm_content` names the post, `utm_campaign` its campaign and `utm_source` where it went. Each [ledger](/docs/ledger) entry and its CSV row carry the same `utm_content`, so a row of signups joins to the post that brought them. Connect [Vane](/docs/stack) and each post's signups show there: Vane's attribution counts them by the post's `utm_content`, and each post is marked on its day with its link.
