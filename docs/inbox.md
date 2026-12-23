The inbox holds the replies to and mentions of your connected X accounts and the replies to your Bluesky posts, the company's and your people's, and the comments on your Facebook and Instagram posts, so you answer the people who engaged with you first. Replies on Mastodon and LinkedIn are not read: look for those on the network.

## What arrives

Stump reads an account when you press the read button in Inbox or an agent calls `stump.inbox.read` with `poll`. Nothing arrives in between, so make it part of the day. One read of a Bluesky, Facebook or Instagram account covers the 20 latest posts Stump published for it, without a charge; for the agent, an `entry_id` reads one older post. Answers to posts another tool sent are not read. Look for those in the account's notifications on its network.

Replies, mentions and quotes, each with its thread, author and link, rendered as text. On X, mentions are read at X's metered price from your [price table](/docs/networks).

On Facebook and Instagram, **Check for new** reads the comments on the latest posts Stump published, or on one you choose. Stump reads them when you ask and not by itself. This needs the comment permissions of the [sign-in](/docs/networks#meta-access). Meta may keep back who wrote a comment on Facebook.

Stump does not collect replies or mentions from Mastodon or LinkedIn. Look for them on the network itself. An agent that lists the inbox of such an account is told so in `not_collected`. On Mastodon it can still answer a post whose address you give it: `stump.drafts.write` with `format: reply` and the address in `reply_to.url`, then `stump.items.schedule`.

## Working the inbox as a team

Open an item to assign it to an editor, admin or owner who has joined the team. The teammate sees an assignment notice in Inbox and finds active items assigned to them under **My Inbox** across their accounts. Opening an assignment notice clears it.

Use labels to track topics. **Snooze** moves an item to **Snoozed** until its return time. **Mark done** moves it to **Done**, where you can reopen it.

## Answering

Reply in public to someone who engaged with your account first. On X, Stump allows one reply per interaction, as X's developer guidelines ask, and an AI-drafted reply on X waits for X's prior approval, so on X write the reply yourself. Facebook and Instagram comments also take one reply each, in words you or your agent give.

Every reply passes the same checks as a post: [disclosure](/docs/disclosure), claims and near-duplicates.

## Orbit

With Orbit connected, a person who asked a question or engaged with substance can go to Orbit as a contact, with the public post they wrote. See [Orbit and Vane](/docs/stack).
