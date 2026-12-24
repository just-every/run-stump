Stump sends you a mail when a post needs you, so you can close the browser once your posts are scheduled.

## What you hear of, and when

| What happened | When the mail goes |
| --- | --- |
| The network refused a post, or took only part of a thread | Within a minute or two |
| A network did not confirm a post, or took it and could not show it, so it may or may not be out | After five minutes, if it is still not confirmed. A send that was cut off is told after thirty |
| Stump stopped a post before it went out: a check, a missed time, a sign-off, a limit that needs a person | Within a minute or two |
| The sign-in of a connected account ended | Within a minute or two of Stump finding out, in one mail however many posts wait: which account, since when, the times of the posts it holds, and the page to sign in again. An account with no planned post is told too, for three days |
| An agent asked to publish and nobody has said yes | A day before the post is due, or before the request itself ends if that is sooner. A request for a nearer time, or with no time, is told ten minutes after it was made, and at once when the post is due within the hour |

A post that waits for a network's limit and is tried again by itself is not a mail. Nor is a request that is no post, such as a change to access: those wait on **Today**.

When you say yes before the mail about a request is due, no mail comes. When its time passes without an answer, the post does not go out and no second mail comes. A post that went out is no mail either: the **Ledger** lists those.

A post that was held because its account had to be connected keeps waiting after you connect it. **Today** then lists what the account holds, with one button that puts back, each at its own time, the posts nobody has changed since they were approved. A post stays held, with the reason beside it, when its words, pictures or time changed, its time has passed, it nearly repeats another post, or Stump sees on the network that somebody put it up by hand. Give each of those a new time, or discard it.

Look at the network yourself before you press when:

- the account is on **X or LinkedIn**: Stump does not read its posts there;
- the post is **an answer** to somebody, or **a picture or link without words**: Stump has nothing to compare;
- Stump says that the account has **more recent posts than it could read**.

Stump marks these posts. If one is already up, open it and discard it. On Bluesky, Mastodon, Facebook and Instagram Stump looks for the rest, when the list opens and again when you press. After that, do not put one up by hand: it still goes out at its time.

After one mail, the next waits fifteen minutes and gathers what happened in between, unless a yes is needed within the hour.

**During Pause nobody is mailed.** While all publishing is paused, no such mail goes out. While one account is paused, none goes out about its posts, and while agents are paused, none about their requests. What is still open is told in one mail once it goes on, as far back as three days. Everything open stays on **Today** and in the list, however old.

A stop from your Business is lasting, and no such mail goes out after it either, also not about posts people schedule themselves. **Settings › Team** and the list say so: look at **Today** each day.

## What it says

Each mail says what happened, what to press, with a link, and what still goes out in the next day. When other requests wait for your yes for later posts, it counts them, so you can answer them all in one sitting. It names accounts, times and error codes. It never quotes a post, a customer or the network's own message: open the link to read those.

Each send is told once, also when Stump learns more about it later. When the mail provider refuses a mail, Stump tries again, first after five minutes and then up to an hour apart. When the provider's answer is lost, the mail may have arrived, so Stump does not send it again; the list shows it as unconfirmed.

## Who gets it

The people who can act on it. For a company account the owner, admins and editors, for a personal account the person it belongs to. Only an owner or admin can connect a company account again, or settle a post that was not confirmed, so only they are told, with the person who scheduled the unconfirmed post. A request for a yes goes to the people your agent rules name.

## Turn it off for yourself

Open **Settings › Team** and choose **Stop these mails** under **Your mail**. It changes only your own mail, and an agent cannot change it for you. When you turn it on again you are told what is still open from the last three days.

## When no mail is set up

Stump uses the same mail as sign-in and invitations: see [Deploy](/docs/deploy). With `MAIL_PROVIDER=none`, and on your own computer, **nobody is told**. Today says so, and so does the agent's daily read. Then your agent can read the same list and tell you itself:

```json
{"name": "stump.calendar.notices", "arguments": {"action": "list", "idempotency_key": "daily-read-1"}}
```

A key that only looks reads it as `stump.desk.read` with `{"action": "notices"}`. It answers `items`, each with `title`, `what`, `press`, `url`, the network's own `reason` and `told` (`sent`, `unconfirmed` or `not_told`) and `mail_from`, the earliest time of a mail still to come. The newest 100 are listed, and `total` counts them all. When `told` is not `sent` and `mail_from` is null, no mail told the person or will, so the agent does. `mail` says whether the person is told at all: `on`, `paused`, `off_for_you`, `refused` or `not_set_up`.
