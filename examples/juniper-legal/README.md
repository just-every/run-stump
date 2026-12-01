# Juniper Legal

Juniper Legal is a fictional 25-lawyer employment-law firm in Toronto. Its
marketing coordinator monitors public developments for the firm's employment
standards, workplace investigations and labour relations groups. Use public
topic terms and public sources for these watches. Keep client names and matter
details in the firm's case management system.

From the Stump checkout root, on your adaptation branch, copy the two example
files and start the checkout.

```sh
cp examples/juniper-legal/branding.json src/branding.json
cp examples/juniper-legal/profile.json src/stump/profile.json
rer dev
```

Wait for browser warm-up, then open the private owner entry. Confirm the
owner at `/setup` if prompted. On Stump's workspace setup page, enter
**Juniper Legal** as the company name if you plan to use its Brand tools.
Select **Open Today** to start using the workspace. The Lobby and workspace
show Juniper Legal, and the signed-in navigation uses a slate-blue accent.
In **Listening**, create a watch named **Ontario hours and leave**
with **Employment Standards** as its **Practice area**. Clear Hacker News
if you are trying this with no external sources. Open **Alerts (optional)**
to see the hourly polling default.
Search for `employment standards` under **Your watches**, then select **Export
CSV** to download the matches. The stable CSV and action field name is
`category`. Teams can edit the frequency on an individual watch.

Commit your chosen branding and profile on your own adaptation branch so you can
rebuild the same application after recovery. See [backup and
upgrade](../../docs/data.md) for the installation archive and restore drill.
