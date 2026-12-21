Rehearse the whole publishing job on your own computer before you connect a real account. The test network is a small Bluesky (handle resolver, directory, the company's server and the public reader) with a release feed. Stump talks to it exactly as it talks to the real network, so everything you or an agent does runs through the same checks, ledger and inbox. Nothing leaves your computer.

## Start it

From the Stump folder, in its own terminal:

```sh
rer run test-network -- --port 48631
```

It prints the line to add, the test account and where to look:

```text
STUMP_NETWORK_EDGE=http://127.0.0.1:48631
Bluesky handle company.stump-test.example, app password test-app-pass-word; release feed https://changelog.stump-test.example/feed.xml; posting rules https://pds.stump-test.example/rules
```

Add that first line to `.dev.vars` in the Stump folder, then start Stump with `rer dev` in another terminal. While the line is there, every request Stump makes to the outside goes to the test network; one it does not serve answers 502 and nothing is sent anywhere else. A deployed Stump refuses to start with it.

## Run the job

1. In **Settings › Accounts**, connect Bluesky as the company with handle `company.stump-test.example` and the app password above. A signed-in person types the app password, for an agent too: the agent reads the account with `stump.accounts.connect` `list` afterwards.
2. Connect the release feed `https://changelog.stump-test.example/feed.xml` in **Settings › Connections**, or with `stump.stack.connect` `connect_feed`. Its release is the source.
3. Find where people ask. Post a question as a reader (below), then create a Bluesky watch for its words (`stump.watches.manage`): the finding shows the question. Add `https://bsky.app` as a venue and read `https://pds.stump-test.example/rules` with `stump.venues.rules` `check_page`, then record what it says.
4. Draft from the release, check it, and schedule it on the company account (`stump.drafts.write`, `stump.drafts.check`, `stump.items.schedule`). `rer dev` runs the scheduler every minute, so it goes out at its time.
5. Read it back: the Ledger, or `stump.ledger.search`, shows the post with the network's own address, and `GET http://127.0.0.1:48631/_test/records` shows what the network holds, independently of Stump: author, text and address.
6. Answer replies: post one as a reader (below), then `stump.inbox.read` `poll` and `list` find it on that post, and `stump.inbox.reply` answers in the same thread.

Drafting with AI needs a provider Stump can reach on this computer; otherwise write the text yourself.

## Play the rest of the network

Send these to the test network's own address, not through Stump:

| Request | What happens |
| --- | --- |
| `GET /_test` | The test account, the feed, any fault that is set, and how many calls it answered and did not serve. |
| `GET /_test/records` | Every post on the network, with author, text, address and the post it replies to. |
| `GET /_test/log` | Every call Stump made, in order. |
| `POST /_test/posts` `{"author": "reader.stump-test.example", "text": "…", "reply_to": "<post address or link>"}` | Someone else posts: a reader replying to the company, or a venue's member posting a hand-off themselves. Then record that post's `url` on the hand-off with `stump.handoffs.check_link`. |
| `POST /_test/engagement` `{"uri": "<post address>", "likes": 7, "reposts": 2}` | The counts the network reports for that post. The Ledger reads them on the next scheduler run. |
| `POST /_test/pages` `{"url": "https://…", "body": "<html>…"}` | That address answers with this page, such as another venue's rules. |
| `POST /_test/faults` `{"create": "lose_ack"}` | The next post is kept and its answer is lost. `"reject"` refuses the next post instead. |
| `POST /_test/faults` `{"read": "missing"}` | Reading a post back finds nothing until you send `{"read": null}`. |

With both faults set, a post goes out and Stump cannot confirm it: the item holds as uncertain for the person who scheduled it, and sending it again is refused. Clear the read fault and resolve it as posted (`stump.items.schedule` `resolve`): Stump finds the original attempt, and the network shows one post.

## Stop it

Press Ctrl-C in its terminal and remove the `STUMP_NETWORK_EDGE` line from `.dev.vars` before connecting real accounts. The test network keeps everything in memory, so a restarted one has no posts or sessions: reconnect the test account after restarting it.
