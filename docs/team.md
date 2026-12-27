Everyone in Stump signed in by invitation, with a role and their connection to the company. An agent acting for a person has exactly that person's role.

## Roles

| Role | Can |
| --- | --- |
| Owner | Everything, including installation settings and transferring ownership |
| Admin | Team, company accounts, network apps, integrations and settings |
| Editor | Venues, brand, claims, drafts, scheduling and publishing to accounts they may use |
| Contributor | Drafts and submissions for sign-off |
| Poster | Their own hand-offs, their own accounts and their own voice guide |
| Viewer | Read venues, calendar and ledger |

A role change applies from the person's next request.

## Sign-off before posting

A post can wait for a yes before it is scheduled. In **Settings › Accounts**, the owner sets the steps for a company account under **Post sign-off**: who looks at it, named people or a role, and whether one of them or all of them must agree. An account with no steps needs no sign-off. A personal account has none: only its own person posts there.

A reviewer can return a draft to its author with **Request changes**. Stump keeps each reason with the revision the reviewer read, even after another edit and submission. The draft stays with its author. Check the current revision’s sign-off separately. Reading an earlier decision gives nobody permission to sign off or post.

For a draft linked to a channel, the contributor who owns it and the team’s editors, admins and owner can reopen the reasons in [Compose](/docs/compose). If the post has variants, choose **View revision history** for the account you want. Open **Earlier change requests**, then **Compare returned revision**. To see two rounds together, choose the two returned revisions. Each reason appears under the words it concerned, even if the wording was identical.

A single draft post without an account also keeps its returns. Its inline comments are separate. Returns made while a post is held or marked ready, or on a thread without an account, have no draft history. Keep a private copy of those reasons before resubmitting.

If you switch back to version 0.1.72, keep linked drafts read-only. Compose in that version shows only the current review. Resubmitting can erase a reason entered in 0.1.72, and editing an image can return private reasons in the response to the editor. Reopen the draft on the current version before resuming edits and reviews. If only the record of a return survived, Stump marks the reason unavailable.

Posts that already stand on the schedule when you set or change the steps have no such sign-off. Stump holds each at its time, until it is signed off and scheduled again. Let them go out first, or take them back to draft and send them for sign-off. The page and an agent's request say so before you agree.

## Inviting someone

An owner or admin invites a person by email with their name, role and connection: founder, employee, contractor, investor, advisor, friend or family. They may add the person's disclosure lines. The person joins when they sign in with that email. Nobody joins without an invitation. The link in it works for seven days, and **Settings → Team** says until when. Invite the same address again after that and a new link goes out. Before that no second mail is sent: cancel the invitation first, then invite them again.

Until they sign in, an invited person holds nothing: a hand-off, a draft in their voice or a voice guide for them is refused with "<name> has not accepted their invitation yet".

### On your own computer

Mail is not sent locally, and Stump says so when you invite someone: "<name> is invited", not that an invitation was sent. They sign in from this computer instead: open `/signin` in a browser that has opened the `RER_OPEN` link, and choose **Sign in as <name>** beside them. That accepts their invitation and opens Stump with their role. `rer dev --as person@example.com` starts the app signed in as them. Once deployed with mail, they use the sign-in link Stump emails them.

## The owner

The owner cannot be removed or demoted until ownership is transferred to someone else, and the transfer is recorded. Nobody can widen their own access.

## When someone leaves

Removing a person lists their open hand-offs and the posts that go back to draft, so nothing is lost.
