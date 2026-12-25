Connect the network accounts Stump publishes to, in **Settings › Accounts**. Each account belongs to one person or to the company, and there is no pool of shared accounts.

Stump posts to six networks: Bluesky, Mastodon, X, LinkedIn, Facebook Pages and Instagram. You can [write a draft](/docs/compose) for one before you connect its account, but posting needs the account. A Mastodon account needs no app of your own, so it is the quickest first one.

## Who owns an account

- **Your own account.** You connect it yourself, through the network's own consent screen.
- **The company's account.** An admin connects it and names it as the company's. It stays when that admin leaves.

Disconnecting an account takes every post queued on it off the schedule and lists them for whoever can reschedule them.

Some networks end an account's access on a date that only its owner can move, such as LinkedIn for most apps and Instagram after 90 days. Your agent can read that date, and is warned when it schedules a post past it. The app shows neither: there, the account reads as expired once the date passes. A post planned past the date goes out at its time if the owner has reconnected by then, and is held if not.

## When an account stops working

An account the network refuses reads **expired** in **Settings › Accounts**, with the reason, and Stump sends nothing on it. Whoever owns it presses **Reconnect** and signs in again, or types a new app password where the server has no consent screen. Do not disconnect it first: that takes its posts off the schedule.

Reconnecting takes only the account it was. Browsers often stay signed in to another profile, so if somebody else's opens, Stump refuses it by name and changes nothing: sign out at the network and reconnect again. Another profile is connected as an account of its own and gets none of the waiting posts.

When the network withdraws the access, for example because the owner removed Stump from the apps there, everything scheduled on the account is held at once. Reconnecting sends nothing by itself. The held posts are listed on Today, where one button puts back all that are still as they were approved, each at its own time. An agent can ask for [one yes for the same posts](/docs/agents#after-a-sign-in-ended). A post that was changed since, or whose time has passed, is scheduled by itself.

The same screen shows an account as expired when this installation has lost the key its sign-in was locked with. [Repair an installation](/docs/data#repair-an-installation) says what to look for first.

## Your own network apps

Stump runs with your company's own developer apps and keys, so nothing depends on anyone else's accounts.

| Network | What you need |
| --- | --- |
| Bluesky | Nothing: sign in through your Bluesky server, or with an app password where it has no OAuth |
| Mastodon | Nothing: Stump registers itself on each instance |
| X | A developer app on pay-per-use pricing, with credits on it: X charges for each post |
| LinkedIn | An app with Share on LinkedIn, which LinkedIn gives without a review. Stump posts to personal profiles only. A person posts on a company page, from a [hand-off](/docs/handoffs#your-own-page-or-profile) |
| Facebook | A Page, one Meta app of the company's own with a role on it for each person who connects, and Stump at a public address |
| Instagram | A professional account linked to that Page, and the same Meta app |

Anywhere else, Google Business Profile, Threads, TikTok, YouTube, Pinterest and Reddit included, a person posts by hand from a [hand-off](/docs/handoffs).

Enter the keys under **Settings › Publishing**. That screen shows each app's callback URLs, scopes and state, and keeps your keys masked.

## X

Each X post's charge from your price table is kept on its ledger entry, and an agent's X post shows its charge on the approval before it goes out. An agent publishes to an X account only when the account carries X's Automated label with its operator named in the bio. Stump cannot see the label: once it is on, record it and the operator on the account in **Settings › Accounts**. Prices and limits are in [Networks](/docs/networks).

## Facebook Pages and Instagram

The owner does this once. Stump cannot do it for them, and neither can an agent.

Have ready: a privacy policy at a public address, an icon, a category and a contact email, which Meta asks for before it publishes an app. Stump itself has to run at a public address, because Instagram fetches each picture from it and Meta sends its two notices there. Meta may also ask for business verification.

1. Create an app at [developers.facebook.com/apps](https://developers.facebook.com/apps), connected to the company's business portfolio, with the use cases for managing a Page and for managing messaging and content on Instagram.
2. Copy the two redirect URLs, the Deauthorize callback URL and the Data deletion request URL from **Settings › Publishing** in Stump into the app.
3. Paste the App ID and App Secret into Stump. One app serves both networks. A new secret for the same app changes nothing else. Another App ID ends every Facebook and Instagram connection, and each account is connected again.
4. Give each person who will connect an account a role on the app. They also need a role on the Page that lets them create content.
5. Publish the app. Until then only people with a role on it see what it posts.
6. In **Settings › Accounts**, connect the Facebook Page and then the Instagram account. The Instagram account is a professional one, linked to the Page. If the sign-in opens several Pages, Stump lists them and you choose one within 15 minutes. If you named one at the start and only one Page has that name, Stump takes it.
7. After the first post, open it while signed out of Facebook.

Meta asks for no App Review while only people with a role on the app connect accounts the company owns or manages. That is Meta's rule and not Stump's promise: [Meta access](/docs/networks#meta-access) has the sources, and what Meta leaves open.

**What goes out.** Text, a link, one picture or several on a Page. One picture or several with a caption on Instagram, which takes no post without one. A link in the text carries its [tags](/docs/links). Videos, Reels, Stories and first comments are not built.

**How a post counts as published.** Stump reads it back from Meta first. If Meta's answer is lost, Stump looks for the post on the account and does not send it again. A busy or used-up limit holds the post and tries again later. When Meta itself is down, Stump keeps trying for up to three hours after the post's time, then holds it for a person.

**Until it is connected**, a post for either network is a [hand-off](/docs/handoffs#your-own-page-or-profile).

**Disconnecting** drops the access Stump holds. It asks Meta to withdraw the sign-in too, once no other connected account uses it. When a person removes the app at Meta or asks Meta to delete their data, Meta tells Stump: every account their sign-in had opened by then is disconnected and its access dropped. A deletion request also gets a page that says what was done. Posts stay on the network and on the ledger.

## Bluesky

Name the account by its handle or its DID. Stump reads who the account is from its public record, the PLC directory or, for a `did:web`, the account's own domain, and connects through the server that record names. Every address on the way, the record's domain, the server and its sign-in server, must be on the public web, and Stump checks each one before it sends it anything; an account whose record names a server off the public web is refused, and so is any answer that redirects to another address. A copy of Stump running on your own computer (`rer dev`) also accepts a test server on that computer when you name it as the server, such as `http://127.0.0.1:2583`.

## Mastodon

Name the instance by its https address on the public web, such as mastodon.social. Stump checks the address before it sends the instance anything, and talks only to that address: an instance that answers with a redirect to another address is refused, so name the address the instance itself answers on. A copy of Stump running on your own computer (`rer dev`) also accepts an instance on that computer, such as `http://127.0.0.1:3000`, so you can try publishing against a test server; a deployed Stump accepts only public instances.

Servers that speak Mastodon's API without being Mastodon connect the same way. Mastodon's own servers have not been tried yet, so look at your first post there yourself.

A post goes out to everyone unless its draft says otherwise: an agent can write one with `visibility` `unlisted` or `private` (followers only), and the approval names who will see it.

The connection records the account's bot flag and whether the instance's rules require it. An agent publishes to that account only when the flag is set where the rules ask for it.
