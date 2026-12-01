Stump works on its own. With Orbit and Vane beside it, a post becomes a contact and a signup you can count.

## Orbit

When a person who can be identified engages with substance on your account, by asking a question, replying with more than a reaction or saying they are evaluating, Stump offers them to Orbit as a contact with the public post they wrote. Stump sends only what is public, and never looks up an email address. Orbit decides whether the person can be contacted. Each offer names the post it came from, so someone who engaged twice, say once with the company's account and once with a teammate's, has two offers and you send the one you mean.

To connect Orbit, open **Signal sources** in Orbit and, under **Configure a source**, enter a source ID and a signing secret of at least 32 characters, then save. Enter Orbit's address, that source ID and the same secret in Stump under **Settings › Connections › Orbit**.

## Vane

Connect Vane to see signup counts for published posts and hand-offs in the [ledger](/docs/ledger). Vane attributes signups using the `utm_content` on your [tracked links](/docs/links). With an annotation secret, each published post also adds a dated note in Vane with its link.

In Vane, add your site and set up a signup goal. Create a read-only key for that site under **Settings › API keys**. Enter Vane's address, site ID, Stats API key and signup goal under **Settings › Connections › Vane** in Stump. The goal defaults to `signup`. To send annotations as well, create an **Annotation webhook** secret in Vane's site settings and enter it in the same Stump form. Without Vane, the tagged links still reach whatever analytics your site uses.

## Connecting them

An admin connects each one with its address and a shared secret. Stump signs what it sends.
