## Import published X posts from Hootsuite

1. In Hootsuite, open **Analytics → Explore → Post performance**. Select only your company's **X** accounts and choose the date range. Include **Social Network**, **Post URL**, **Reposts** or **Quotes** to identify the X posts, then choose **Export → CSV**. [Hootsuite's export guide](https://help.hootsuite.com/s/article/export-analytics-report) · [X report columns](https://help.hootsuite.com/s/article/x-metrics)
2. Sign in as the Stump owner and open **Settings → Import** (`/app/import`). Choose the downloaded ZIP or its post-level CSV under **Switch from Hootsuite**. The table needs **Post ID**, **Date**, and **Message**. Review the counts, changes, skipped rows and any excluded columns or CSV files, then select **Apply import**.
3. Open **Ledger** to see each post's message, date, X link, and imported metrics. Ledger CSV includes the imported results. On the import screen, **Check against Ledger** reconciles the latest batch and **Undo last import** reverses it while keeping entries edited in Stump.

Stump reads English-language X post history and treats timestamps without a time zone as GMT. Blank or unavailable metrics stay empty for a new post. If a later report leaves out a figure Stump already has, with an empty cell, a dash or no such column, the saved figure stays and review lists it as kept from an earlier report. A zero or a lower number in the later report replaces it. A later report without **Post URL** keeps the link an earlier one gave. Review names columns such as author and tags that Stump leaves out. Re-uploading the same report keeps one entry per X post. If a ZIP contains multiple X post tables, upload each CSV separately. Bulk Composer schedules and reports from other networks are outside this import.

If Sprout Social also reports the same X post, check the shared IDs and apply
the second report to keep its evidence. Ledger shows the first entry once.
If Undo removes it, the surviving report supplies its own words and results.
Older duplicates stay in place. If a Hootsuite import on v0.1.78 or earlier
removed figures its report left out, see [Restore missing figures](/docs/ledger#restore-missing-hootsuite-figures). For an older skipped post, review only the
identical file from the latest applied import you’re keeping. Check the
[previously skipped IDs](/docs/ledger#x-posts-in-two-reports) and any completed
withdrawal before applying a fresh review. Keep edits, removals and erasures.

## Import Inbox history

Erasing an engager by their identifier on the matching network removes their imported contact, conversations and linked messages. Stump withdraws affected CSVs and import snapshots. A later review refuses a file containing the erased identifier or a linked record ID. Exclude those rows from the next export.

1. In Hootsuite, open **Nest → Exports**. Download the Contacts, Open conversations, Resolved conversations and Messages CSVs for the company. Choose an on-demand Messages export to include the content Hootsuite makes available. Use consistent dates, channels and time zones across the reports. [Hootsuite's Inbox export guide](https://help.hootsuite.com/s/article/export-inbox-data)
2. In **Settings → Import**, select the matching Hootsuite report type and file. Review the source row count, edits, duplicates and rows Stump could not carry. Apply the reviewed plan. Open and resolved exports share the same Conversation ID. A record with an older **Last Updated** timestamp and an explicit offset cannot replace a newer one.
3. Open **Inbox → Hootsuite history** to find contacts, conversations and messages by their original IDs. Each record keeps the exported fields and timestamps as text. Hidden or deleted messages keep the source dates and omit bodies. A later export cannot restore a withheld body. If a scheduled export omits a previously imported body, review reports a conflict and keeps the earlier record. Hootsuite omits LinkedIn message bodies and the CSVs carry URL references without media files.
4. Use **Check against Hootsuite history** for a receipt. **Undo last import** reverses the latest applied file of the selected report type. Uploading the same report again keeps the records as they are.

History is private to the Stump owner. Stump preserves statuses such as Pending or Resolved in history. Imported history does not run queues or reply to conversations. The Inbox Users CSV reports activity, so the Users review shows each row with the reason Stump cannot use it to transfer active membership or grant access. No invitations or customer messages are sent during import. Hootsuite's content calendar, account credentials and reports outside the types above have no move-in path here.

## Run the import as the company's agent

An agent the owner allows under **Settings → Agents** brings the published posts in with `stump.data.import` and `source: "hootsuite"`, in the same steps as [a Buffer move](/docs/switch-from-buffer#run-the-move-as-the-companys-agent). Send the post-level CSV as `text`.

Inbox history is private to the owner, so its reports need the owner's signed-in session. Use the same reviewed owner-session door as the screen. Given an existing approved owner browser state and a local export file, the helper drives the file picker and prints counts, reasons and timings. Use `--apply` to authorize applying this run's review. Keep the browser state private. For Conversations, run once per exported CSV.

```sh
node scripts/stump/move-hootsuite.mjs --origin http://127.0.0.1:8787 \
  --owner-state "$owner_browser_state" --report messages --file "$hootsuite_messages"
```

The report names are `posts`, `contacts`, `conversations`, `messages` and `users`. For an integration that already has the owner's session, the screen uses `POST /api/operator/import/{uploads,plan,apply,reconcile,undo}?source=<source>` with the app's exact Origin. The source names are `hootsuite`, `hootsuite-inbox-contacts`, `hootsuite-inbox-conversations`, `hootsuite-inbox-messages` and `hootsuite-inbox-users`. The file is uploaded in SHA-256-checked 64 KiB chunks. Apply supplies the plan ID and reviewed fingerprint.
