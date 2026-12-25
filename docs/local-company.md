Everything an agent needs to post for a local company on Facebook and Instagram, on one page. Read [Agents](/docs/agents) for how the door works.

## The owner's one-off step

Call `stump.accounts.connect` with `list`. Under `apps`, `facebook` reads `not_created` until the company has its own Meta app. `apps_url` is the page where the keys go and `accounts_url` the page where accounts are connected: give the owner both.

If the owner wants the posts to go out without them, ask for this first. It is done once and covers both networks. Send the steps in one message, from `stump.setup.apps` `list`, which holds the exact addresses to paste. [Facebook Pages and Instagram](/docs/accounts#facebook-pages-and-instagram) explains each step. They need ready:

- a Facebook sign-in that can manage the Page, and an Instagram professional account linked to it
- a privacy policy at a public address, an icon, a category and a contact email, which Meta asks for before the app can be published
- a Stump at a public address. Instagram fetches each picture from it. A Stump on the owner's own computer also has to be running when a post is due.

Only the owner can sign in at Meta. An outcome of `choose_page` lists the Pages the sign-in opened: ask which one, then call `complete` with the `connection_id` and that `page_id`.

Meta decides how long its part takes, and may ask for business verification. Do not promise a day before both accounts read `connected`.

Until then you can already write, attach pictures and check. Leave out `account_id` and name the `network`; once the accounts are connected, name the `account_id` when you schedule. If the owner would rather post by hand, see [Without a connection](#without-a-connection).

## Write one post for both

Ask first for the company's time zone, if nobody told you. Stump does not know it: name it as `time_zone` when you schedule, or give the time in UTC.

1. Record the company's web address with `stump.links.manage` `set_rules` as `own_domains`. Links to it then go out with visible `utm_` tags, so ask the owner first. Then `stump.brand.manage` `site_read` gives you the text of its pages.
2. Record the offer as a claim with its proof: `stump.brand.manage` `claim_create`, with the web page as the source. A price, an end date or a number that matches no claim holds the post. Keep the price, the date and the service in one sentence, worded like the claim. Put greetings and lead-ins in a sentence of their own.
3. With both accounts connected, call `stump.drafts.write` `master` with both `account_ids`. Each account gets its own variant: change one with `stump.drafts.revise` `save`. One yes then covers both.
4. Attach the picture to each variant with `stump.items.media`, at most 1,900,000 bytes, with a description of what it shows. A phone photo is larger: resize it to about 1600 pixels wide first. Instagram takes no post without a picture, and only JPEG from 4 by 5 to 1.91 by 1. To swap a picture, attach the new one with `replaces` and the old `media_id`.
5. An address in an Instagram caption cannot be tapped and goes out as you wrote it. Point to the profile or a phone number.
6. Run `stump.drafts.check`. Mend every flag that is `blocking`. To see whether publishing is paused, read `paused` in `stump.calendar.plan` `range`. `stump.calendar.pause` `state` says the same. Both only read.

## Schedule, and what the owner's yes does

Call `stump.items.schedule` with `schedule_master`, or `schedule` for a single post. When it waits for the owner, the answer carries the address of the request. Tell them which post and time each address is for, and when it ends (`expires_at`), which can be days before a later post is due: a yes is needed before that, and before the post's own time. A later yes sends nothing.

The yes itself puts the post on the schedule. The owner need not write to you, and you need not call again. To see it, read the post with `stump.drafts.revise` `get`: `scheduled` with its time.

## What became of it

Read the post again after its time:

| State | What to tell the owner |
| --- | --- |
| `posted` | It is out. `url` is the network's own address |
| `held`, `reconnect` | The sign-in ended and nothing went out. Give the owner `reconnect_url` of each account, from `stump.accounts.connect` `list`. Then see below |
| `held`, `rate_limit` or `day_limit` | The network is busy. It goes again by itself |
| `held`, `overdue` | Its time passed in a Pause, or by three hours while Meta was down or Stump was not running. It does not go out by itself. Ask for a new time |
| `uncertain` | The network's answer was lost, so it may be out. Never write it again |

- **Uncertain.** Call `stump.items.schedule` `resolve` with `decision` `posted` and no `url`. Stump looks for the post on the account and records it. Looking is everyday work, so it does not wait for the owner; `retry` can send, so it does. Meta can take a few minutes to list a post. `outcome_unconfirmed` means Meta could not say yet, or the address you gave does not name a post: ask again later, or give the address the network shows for the post itself. `not_found_at_network` means Meta's whole list was read and the post is not there. `decision` `retry` looks first, and sends only when that is so.
- **After a reconnect.** A post that reads `held` stays held, also when its time is still to come. It is not on the calendar: find it with `stump.drafts.revise` `list` and `state` `held`. The accounts come first, because nothing can be scheduled to one that has expired. Once `list` reads `connected`, call `stump.items.schedule` `put_back` with the `account_id`, once for each account: one yes returns every post nobody has changed to the time it had. Read `put_back_preview` first and have the owner look at the network for each post with `look_first`: Stump cannot tell whether it is already up by hand. `left_out` names each of the others and why. Give those the time the owner chose with `schedule`, or `publish` for now. Under **Ask first** each call needs a new yes, so ask while they are still there. The owner can also press **Put back** on **Today**. A mail tells them when a sign-in ends, where the installation sends mail; `needs_you.sign_in_ended` in `stump.calendar.plan` `range` tells you.

## What came back

- **Likes, comments and shares.** `stump.ledger.search` `get` with the entry: `performance` has one reading a day for the seven days from when the post went out. The first can be taken the minute it goes out, so it says little. An empty list means none has been taken yet. Say when the last one was read. Null means unknown, never zero: Facebook leaves shares out when it has none to give, and Instagram gives none. When the newest reading has no figures at all, `performance_note` says why.
- **A post someone removed.** Later readings turn null. Meta gives the same answer for a removed post and one Stump may no longer see, so say that it cannot be read, and ask the owner to open its address. When they say it is gone, record that with `stump.ledger.correct` `mark_removed`. On a post that is still up, the same call deletes it.
- **Questions.** `stump.inbox.read` `poll` with the `account_id`, then `list`. It reads the 20 latest posts Stump published; an `entry_id` reads one older post. Answer each once with `stump.inbox.reply`. Answers wait for the owner separately from posts. With **Ask first** for sending outside the company every one waits, also when the owner tells you to go ahead. With **Allow** they go out at once. When the policy names neither, the first one waits and the owner can let later ones go. Comments on an `uncertain` post can be read once it is confirmed. When `poll` answers `incomplete`, the post has more comments than one read takes: tell the owner that older ones were not read.
- **Clicks.** Only a [short link](/docs/links#branded-short-links) or a connected Vane counts them, and neither can be added after the post is out.
- **Not known at all:** how many people saw a post, and bookings made by phone.

## Without a connection

A post for an account nobody connected, and every Google Business Profile update, is a [hand-off](/docs/handoffs#your-own-page-or-profile): you prepare it and a person puts it up. Ask the owner in one message for the web address of each Page or profile and who posts there. Then:

1. `stump.venues.manage` `create` with `kind` `own_channel`, `status` `ready` and that address as `url`. It needs no posting rule.
2. `stump.venues.members` `add` with the person. `handle` is the Page's or account's name in its address.
3. Draft with the `venue_id`, `person_id` and `product_id`, attach the picture, and call `stump.handoffs.prepare` with the same three and the `item_id`.
4. When the person sends the link they got from **Share**, record it with `stump.handoffs.check_link`. Likes and comments there stay unknown.
