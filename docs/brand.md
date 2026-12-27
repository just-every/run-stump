Stump keeps your products, the claims you may make with their proof, and each person's own voice. Every draft is checked against them.

## Products

For each product: its name and other names, a one-line description, audience, URLs, the competitors it is compared with, the words it uses and the words it avoids, and its tone. In **Settings › Brand**, **Add product** takes them all; on a product already there, its tone, words and **Add description, audience and links** edit in place and save as you leave each field. A draft that uses an avoided word cannot be marked ready until the word is gone. Drafting, disclosure and listening all read this, so a mention of a product or a competitor is recognised wherever it appears.

A name is recognised whatever its capitals, so "orbit" names Orbit. When the name is also an everyday word, as Rota is, tick **Count Rota only when written Rota** under the product: then "Rota" names it and "a month rota" does not, in drafts and in what [listening](/docs/listening) finds. Agents set the same with `match_case` on `product_create` or `product_update`.

## Claims

**Keep each measurement together.** One run sorted 20 folders in 10 minutes. A second run sorted 30 folders in 12 minutes. If you put both runs in one proof note, “30 folders in 10 minutes” can match even though neither run showed that. Save a separate claim and proof note for each run. Check the count and time together against the original record. Check the units too, including the unit of time. A match can miss a change from 11 hours to 11 minutes. Compare each claim with its original record before asking anyone to review tone.

- **Allowed claims**, each with its proof (a URL, a document, a number or a date), an owner and a review date. A claim past its review date reads as stale until its owner renews it.
- **Banned claims**, each with the reason.
- **Comparative claims** against a named competitor, each with a dated source.

Each claim has **Edit** and **Retire** beside it, for its owner and for editors. **Edit** opens its fields in place: fix the wording, the proof, the product or the review date, then **Save claim**. **Retire** takes a claim that is no longer true, or no longer how you say it, out of the check: it moves under **Retired claims** with the drafts that used it, and a draft still waiting that leaned on it is flagged again at once, so the sentence is backed by another claim or taken out before it goes out. **Bring back** undoes it. Agents do the same with `claim_update` (`every_product: true` moves a claim to every product) and `claim_retire` (`retired: false` brings one back); `claim_list` answers current claims, and `include_retired` adds the retired ones.

## The claim check

Before a post can be marked ready, Stump finds its factual product claims and matches each one to a current claim:

- an unmatched claim is flagged for someone to back or remove;
- a banned claim stops the post;
- a stale claim is flagged;
- a number that matches neither the claim nor its proof can be [flagged with figures from both](#numbers-against-their-proof), and
- an attached image without alt text stops the post until its alt text is set.

A sentence can make several claims, so the check reads it clause by clause: "New in 2.4: when a client is 7 days late, Hourglass sends a reminder" is one claim about the reminder, and a lead-in such as "New in 2.4" claims nothing. A link after a sentence is not part of its claim.

### What it reads as a claim

In a post about a product, these are claims to back, whether or not the sentence names the product:

- a number that states a result, a price or a promise: a percent, a multiple, an amount in dollars, pounds or euros, or a count that says what the product does, how fast, or how many people use it ("cuts triage time by 30%", "set up in 5 minutes", "£29 a month", "trusted by 500 teams"). An everyday number is not a claim: how long a class lasts, when the doors open, a date, or how many tips are in the post ("two minutes of running", "a 45-minute class on 12 March");
- a comparison, a superlative, a guarantee or a compliance statement ("faster than Deputy", "the fastest", "zero downtime", "SOC 2"). "First" and "only" count where they rank something ("the first in town", "the only planner for studios"), not in "first, call us", "your first visit" or "we only ask that you bring water";
- what the product does: "adds a weekly summary", "It also syncs with Stripe now", "Now you can edit each reminder", and what a person does with it, "the manager approves in one tap".

### Numbers against their proof

**A match means Stump found a current claim for your sentence.** [Read the source](#what-you-still-review) to see whether it supports what you wrote.

For counts and times, Stump compares numbers with the same unit. A number can match either the saved claim or the text recorded as proof, even when the two disagree.

In the match details, the saved claim comes first. In this example, the proof note after the dot (·) quotes the source.

> The folder jig sorts 20 folders in 10 minutes. · The folder jig sorts 20 folders in 12 minutes.

- **10 minutes** matches the saved claim. The note does not support that time.
- **12 minutes** also matches. This is the only time the note gives for 20 folders.
- **14 minutes** matches neither. The warning says "differs from the proof" and lists both 10 minutes and 12 minutes. It doesn't tell you which to use.

If the claim and the note both say **10 minutes**, only that time matches. The warning for 14 minutes then lists 10 minutes alone.

Each time in a range needs its own support. If the claim and the note both say 13 minutes, the check flags the 8 in **8–13 minutes** and the 18 in **13–18 minutes**. It reads a range written with a hyphen, a dash or "to". It can still pass "between 8 and 13 minutes" and "8 or 13 minutes", because the 13 matches. Check both ends of those yourself.

A percent or multiple is weighed against the claim's percent or multiple ("50% faster" against a proven 30%), and a price against its price; one the claim and its proof state none of ("50% cheaper" against "Cheaper than HubSpot") is flagged as not in the proof.

### What you still review

**Read the original source even when the check passes.** Compare its words with your sentence, the saved claim and the proof note. The words after the dot may be just a document name. Stump doesn't read the document for you.

Check the units, what was counted and under what conditions. "Up to 20 folders" and "20 folders" make different promises.

If the numbers disagree, use the source to correct the claim and its proof note together, then check the sentence again. If you can't tell which number the source supports, leave it out.

Read every post before it goes out. Stump finds claims by how they are written, so a claim worded unusually ("managers can sign off swaps without a call") may pass unflagged, and a plain sentence may now and then be flagged when it is not a claim.

A post passes when every claim in it is matched and nothing stops it. A sentence that only says what the product does, with no number, comparison or guarantee in it, does not stop the post from being marked ready, but it stays flagged, and the post has not passed, until someone backs it or removes it. A price in pounds or euros without its proof, or with another number than the proof's, is flagged too and stops nothing, so check it yourself. So is how many people use the product when the post calls them something other than users, customers, teams or companies ("10,000 studios use Quillmere").

## Backing a claim from a draft

In Compose's checks, a sentence that only says what the product does has **Back claim** beside it. It opens **Settings › Brand** with that sentence as a new claim, for the draft's product. Add its proof and review date, and Stump records the claim, matches the sentence to it and takes you back to the draft with its checks run again.

A claim that stops the post has **Fix claim** and **Update the proof** beside it. **Fix claim** selects the flagged words in the variant, so typing replaces them: the banned or unproven sentence, or the number that differs from its proof ("$12" in "$12 a month"). **Update the proof** opens **Settings › Brand** the same way as Back claim, so you can record the proof that backs it. A banned claim has only Fix claim: it comes out of the post.

The check runs the same way for people and for agents.

## A person's voice

Each person may have a voice guide built from writing they choose, with notes on what they say and never say. A voice guide drafts only that person's posts, and it never passes to anyone else.
