Stump works on its own. With Orbit and Vane beside it, a post becomes a contact and a signup you can count.

## Orbit

When a person who can be identified engages with substance on your account, by asking a question, replying with more than a reaction or saying they are evaluating, Stump offers them to Orbit as a contact with the public post they wrote. Stump sends only what is public, and never looks up an email address. Orbit decides whether the person can be contacted. Each offer names the post it came from, so someone who engaged twice, say once with the company's account and once with a teammate's, has two offers and you send the one you mean.

To connect Orbit, open **Signal sources** in Orbit and, under **Configure a source**, enter a source ID and a signing secret of at least 32 characters, then save. Enter Orbit's address, that source ID and the same secret in Stump under **Settings › Connections › Orbit**.

## Vane

Stump can [tag links to your own sites](/docs/links). Vane counts visits that started with each `utm_content` and how many reached your signup goal. [Check which links went out](/docs/ledger#link-traffic) before attributing visits to a post. A directory may strip a tag or several listings may use it. Each published post adds a dated note in Vane with its link, so changes in traffic line up with what went out.

Vane is Run Edit Run's own analytics. To run it beside Stump on your computer: `rer dev just-every/run-vane`, then in Vane add your site and, in its settings, create the **Annotation webhook** key (shown once). Enter Vane's address, the site id and that key in Stump under **Settings › Connections › Vane**. Without Vane, the tagged links still reach whatever analytics your site uses.

To see visits in Stump, install Vane’s tracker on the destination under your site’s consent settings. Create a read-only Stats API key for that site in Vane and enter it separately in **Settings › Connections › Vane**. To count visits that led to signup, also enter the exact goal name from Vane. Stump reads aggregate counts when a team member or agent opens a tagged post. It sends the site ID, post tag and optional goal name to the connected Vane site. It stores no visitor records.

Reconnecting replaces the keys. Leave the Stats key and goal blank to keep only annotations. Disconnecting removes both keys.

## Connecting them

An admin connects each one with its address and a shared secret. Stump signs what it sends.
