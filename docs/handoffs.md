Where a venue keeps posting for its members, Stump hands the post to the named member. They get the rules and the facts with proof, plus a draft where the venue permits one. The member posts by hand and records the link. Hacker News hand-offs carry the link and sourced facts for the named author to write from.

## Start a hand-off

If the draft needs an independent tone review, choose **Hold for tone review** in [Compose](/docs/compose#hand-the-saved-post-to-its-member) before the first save. The hold keeps that draft out of the queue while people with access can still read it. Approval and release are separate. Once an editor releases that revision, prepare it as usual. A tone request cannot recall an existing job. A hold on a job in the queue keeps its own reason and review date.

For an existing post, use **Hand off saved draft** in [Compose](/docs/compose) or **Draft plan**. You can also open **Venues**, choose the venue and use **Routes → Hand off → Saved drafts**. Match the draft ID and revision even when two posts have identical text. Check the member and handle, product, words and pictures. Choose a due date and lapse action, then hand off that revision. The member sees it in **Hand-offs**. Stump sends no notification and schedules nothing.

If the reply never arrives, reopen that draft. **Open hand-off** takes you to the existing job. Check **Hand-offs → Everyone** and the member’s queue before trying again. Pasting text creates a new, separate revision 1. Earlier copies keep their IDs and history. Check them for previous delivery before skipping any duplicate with a reason.

To start fresh, use **New draft or brief**. If no saved draft is available, the new form opens directly. Choose the following.

- **Who posts**: a member of the venue (anyone else gets the venue's join steps first). An invited teammate can receive a hand-off once they have accepted their invitation by signing in; until then the hand-off is refused with that reason.
- **Product**, the **due** date, and what happens **if it is not posted by then**: let it expire, hand it to the next member, or move it to the venue's next opening.
- Optionally the **thread** it belongs in (a link on the venue), and a **draft**: write it, leave it empty for a brief with talking points, or let your [AI provider](/docs/ai-provider) draft it where the venue allows AI-written text.

The brief opens next. Editors and admins hand off to anyone on the team; a contributor hands off only to themselves. From **Listening**, a finding on a venue you have recorded has **Hand off** too, with the thread filled in.

Stump defaults to letting a hand-off expire. Your installation can set a different default for the venue form and the Listening shortcut. You can still choose another action on the venue form.

An agent uses `stump.handoffs.prepare` with the saved `item_id`, its `expected_revision`, matching `venue_id`, `person_id` and `product_id`, a future `due_at` and a `lapse` action. A new hand-off can take a thread and new text instead. Preparing or editing the brief, preparing a Show HN kit and reading the queue are internal work. They follow your company’s **standard** policy. Asking the AI provider to write a draft uses **external** policy. The named member still joins and posts in person. A policy that blocks **gated** actions still blocks the agent from making a join application.

## Your own page or profile

A post for one of the company's own pages is a hand-off where Stump cannot publish it:

- a **Facebook Page or Instagram account** that no connected account reaches;
- a **LinkedIn page**, because Stump posts to a member's own LinkedIn profile and to no page;
- a **Google Business Profile**, always, because Google grants that access company by company.

1. Record the place under **Venues** as your **own channel**, with its own address, such as `https://www.facebook.com/yourcompany`, `https://www.instagram.com/yourcompany/`, `https://www.linkedin.com/company/yourcompany/` or the profile's Google Maps link. It needs no posting rule. Add the person who manages it as a member, with the name of the page they post as. Without that the brief shows its join steps first.
2. Ask your agent to write the draft for that venue, that person and the product, and to attach its picture. Reopen the saved draft to check the pictures and their alt text. The check says what Facebook, Instagram or Google would refuse, with the limit and what to change.
3. The agent hands it off. A draft the network would refuse is not handed off, and the answer says why. The brief carries the text, the picture, the tagged link and the place.
4. The person finds it under **Hand-offs**, posts it and records the link they get from **Share**. The post then counts as posted, confirmed by that person. Its likes and comments stay unknown.

The person must have signed in to Stump, and the owner must have recorded them as an employee or founder under **Settings → Team**. Anyone else gets talking points in place of the draft and picture.

The agent does this with `stump.venues.manage` `create` (`kind: "own_channel"`, `status: "ready"`, `url`), `stump.venues.members` `add` (`person_id`, `handle`), `stump.drafts.write` `create` with the same `venue_id`, `person_id` and `product_id` as the hand-off, `stump.items.media` for the picture and its alt text, and `stump.handoffs.prepare` with that `item_id` and its latest `expected_revision`. A company without a product on record names one after itself with `stump.brand.manage` `product_create`. `due_at` is when the hand-off lapses: give the end of the day it belongs to, and tell the person the hour, because Stump sends no reminder.

## What a brief holds

- The exact thread or channel, and why it fits.
- The venue's rules, each with its source.
- The facts and claims, each with its proof.
- The disclosure line.
- A draft in the person's voice where the venue permits one, or a brief for them to write from. On Hacker News the named author writes the post and replies on Hacker News.
- The product's link with its [tags](/docs/links) and **Copy link**. Stump assigns the hand-off's short ID as `utm_content`. [Check the recorded link](/docs/ledger#link-traffic) before attributing visits. A venue that bans links gets none, and a company with no own domain set under **Settings › Connections › Link tags** has no link to tag.

Someone outside the company, such as an investor or a friend, who recommends a product gets talking points and facts only, and says the words are their own before the post is recorded.

## When a saved draft changes

Use only the checked revision in the current brief. An edit in that brief saves a new draft revision and runs the checks again. A later save in Compose or Draft plan withdraws the earlier copy and attachments. Stump can stop further downloads. It cannot recall a copy already on a device. Discard that copy. If a post already went out, reconcile its link before doing more work.

For an unposted, withdrawn revision, choose **Skip** and give the reason. The newer draft stays in Compose. Review the new revision and prepare it afresh. If the draft had a tone review, even an edit in the brief withdraws the old copy and needs a fresh review and release in Compose. If an agent’s retry reports `variant_unavailable`, open the current hand-off to check what changed.

A hand-off that began as new text or was prepared before v0.1.74 may have no recorded draft revision. In that case, Stump can check only a matching first revision. Saving again in Compose withdraws the pack even if the words match or only a picture changed. Skipping, expiry or reassignment cancels only a matching first revision. Later revisions stay in Compose. Editing a current draft in the brief records the revision it covers.

## When a hand-off is held

A hand-off waits, with the reason on it, while something stops the post:

- A venue rule. A venue that keeps self-promotion to its weekly thread holds a hand-off aimed anywhere else. One aimed at that thread stays open.
- A draft that nearly repeats something the company posted or queued. The hold links the earlier post and names the hand-off that posted it, and rewriting the draft releases it.
- The venue's shared limit for the period. The hold names the date the venue has room again.

## Who sees a hand-off

Each person works their own queue, ordered by due date. A poster sees only their own hand-offs. A person who is not yet a member of the venue gets its join steps and gates first.

## Record the link

Paste the link to the post. Stump checks that it belongs to the venue (for a Discord server, that the message link's server is the venue's server; see [Venues](/docs/venues)), and where the network offers an official way to confirm the post and its author, uses it. Reddit, LinkedIn, Facebook, Instagram, Google and members-only links are recorded as confirmed by the person, and Stump makes no request to their pages.

For a Reddit reply, copy the full link from **your reply**. If you answered a comment, its link and the link to the submission both leave the brief open. For example, if the brief points to `/r/sewing/comments/abc/pattern/c1/`, the link for your reply might end in `/pattern/c2/`. Stump compares the subreddit, submission and comment IDs. It cannot tell who wrote the reply or whether it directly answers that comment.

Pasting the same reply link again on this brief returns the same [ledger](/docs/ledger) entry. Another brief needs a different reply. If a link is already recorded, check which brief it belongs to before you do anything else. There is no need to post again to settle the record.

A confirmed link marks the hand-off posted. The ledger keeps the posted text when Stump can read it or the poster supplies it. Otherwise the text stays unknown. Stump refuses a different venue or a mismatch with an author it can check.

## Prepare a Show HN

Open your Hacker News venue under **Venues** and choose **Prepare Show HN**. Pick the maker, product and due date. If you're preparing the brief for someone else, supply the demo link and sourced product facts. Choose what visitors can do at the link and leave the title field as it opens. A landing page, signup or waitlist alone holds the brief under the [Show HN rule](https://news.ycombinator.com/showhn.html).

Only the named maker can enter their own title in Stump, through their own signed-in session when preparing the brief. The maker writes the title, body and replies themselves, explains their connection, and submits from their own Hacker News account. When they record the item link, Stump checks the story's demo link and the maker's handle recorded on the venue. Its comments appear on the brief and in **Listening**, with links to reply on Hacker News. The maker can also use **Check for comments** on the brief.

An agent prepares the link and sourced facts with `stump.launches.kit` and the `show_hn` action. Leave publication wording to the maker. The `comments` action reads findings from a posted brief by `handoff_id`.

## When a hand-off lapses

Stump sends nobody a reminder: the hand-off waits in the person's **Hand-offs** list. For a post that belongs at a certain hour, put that hour in their calendar and set the due time later the same day.

Every hand-off has a due date and a lapse action its creator chose: expire it, give it to another member of the venue, or move it to the venue's next open place. When it lapses, the action runs and is logged. A skip needs a reason and frees the venue's place for another post.

A reassigned hand-off appears in the next eligible venue member's queue. If
nobody else can take it, the hand-off expires and the history records why.
