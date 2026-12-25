<p align="center">
  <img src="docs/images/banner.webp" alt="Pancakemaker: Stack your expenses. Keep your data. A stack of pancakes, one color for each spending category, from Midnight Snacks at the bottom to Emotional Purchases at the top." width="100%">
</p>

<p align="center">
  <a href="https://pancakemaker.com/"><b>Open the app</b></a> ·
  <a href="https://demo.pancakemaker.com/"><b>Try the demo</b></a> ·
  <a href="#run-your-own-pancakemaker"><b>Run your own</b></a> ·
  <a href="CHANGELOG.md"><b>What's new</b></a>
</p>

<p align="center">
  <a href="https://github.com/momentmaker/pancakemaker/releases/latest"><img src="https://img.shields.io/github/v/release/momentmaker/pancakemaker?color=07a088&label=release" alt="Latest release"></a>
  <a href="https://github.com/momentmaker/pancakemaker/actions/workflows/ci.yml"><img src="https://github.com/momentmaker/pancakemaker/actions/workflows/ci.yml/badge.svg?branch=main" alt="Test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/momentmaker/pancakemaker?color=7d52a8" alt="MIT license"></a>
</p>

Pancakemaker is an open-source expense tracker for personal and business spending. It works offline and keeps your ledger in your browser, so you can start without an account. Add it to your phone's home screen or install it on your computer, and it opens like any other app. When you want the same ledger on both, sign in with your email to turn on sync. Or run your own copy on a free Cloudflare account.

<p align="center">
  <img src="docs/images/tour.gif" alt="A short tour on a phone: adding an expense, tapping a layer of the pancake stack to see where the money went, and paging through a year in pancakes." width="820">
</p>

The [demo](https://demo.pancakemaker.com/) has seven made-up people with two years of spending each. Start with **Chaos Goblin**. It's for looking around: receipts, sync, quick capture, search, shortcuts, import, export and connecting an AI are only in the app.

## What it does

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/capture.webp" alt="Typing flat in quick capture, which suggests flat white, $4.50, Meals.">
      <h3>Add it before you forget</h3>
      <p>Tap <b>+</b> on your phone. On a computer, press <kbd>:</kbd> and type <code>flat white 4.50</code>. It remembers the category of things you buy often.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/receipts.webp" alt="A cafe receipt next to a form with its amount, category, date and description filled in.">
      <h3>Let the receipt fill in the form</h3>
      <p>Take a photo, add a PDF, or forward the email it came in. Nothing is added until you confirm it. Receipts need sync, and automatic reading is off until you turn it on.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/review.webp" alt="A list of what changed between two years: Chaos Consulting up $450.00, Cursed Objects up $395.49.">
      <h3>See why this year cost more</h3>
      <p>Compare any two years and see which categories changed, which expenses caused it, and which subscriptions got pricier.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/taxes.webp" alt="Closing the year: 14 expenses, 2 steps left, with one receipt to review and three receipts missing.">
      <h3>Be ready for tax time</h3>
      <p><b>Close the year</b> finds missing receipts and possible duplicates. The <b>Tax Pack</b> is one ZIP with your business expenses, totals and receipts, for your accountant or an AI.</p>
    </td>
  </tr>
</table>

<details>
<summary><b>Everything else it does</b></summary>

**Track**

- **Personal and business ledgers.** Categories and panels stay separate. Panels can group daily spending, trips, projects or recurring bills.
- **Many currencies.** Track expenses in the currency you paid in, and choose a home currency for reports.
- **Recurring expenses.** Set up monthly or annual charges. **Upcoming** shows what renews next and what got more expensive. Stop a series at any charge.
- **Fast on a keyboard.** Press `/` to search, `⌘K` or `Ctrl+K` for commands, and `?` for all shortcuts.
- **Receipts by email.** Forward them to `receipts@pancakemaker.com` from the address you sign in with, or share a photo or file through your phone's Mail app. They wait in **Receipts to review**. Self-hosted copies don't have this.
- **Undo.** Edit, move, duplicate or remove an expense from almost anywhere, and take a removal back.

**Understand**

- **Pancake Stack and spending pace.** Tap a layer to see its share and the expenses behind it. Spending pace compares this month with your usual month.
- **Monthly and yearly reviews.** See what changed and why, recurring against one-off spending, and what next year already costs.
- **Year in pancakes.** Look back at a year in a few playful cards, and share one as a picture. Amounts and names of expenses are left out unless you switch them on.
- **Would you buy it again?** Answer yes, maybe or no, then filter a category to the things you regret. Count how often you use something to see its cost per use.
- **Lenses.** Tag expenses like `+japan-trip` to add them up across categories and months, then share the recap.

**Bring in, take out**

- **Import with your own AI.** Preview the transactions, check for possible duplicates, and undo an import as a batch. Save the mapping of a CSV for next time.
- **Export.** Download CSV or JSON for any dates.
- **Tax Pack for any dates.** It includes personal expenses tagged `+deductible`, uses the exchange rate of each day, and names what's missing.
- **Backups.** Download everything except the receipt files as one `.pancake` file. Restore it on another device, or merge it into an existing ledger.

</details>

## Connect your own AI

Let an AI app such as Claude work with your ledger. Ask it "What did I spend on travel this year?", or hand it a folder of receipts and say "Add these."

You choose whether it can only read or also edit. **AI activity** lists every change it made. For 90 days you can undo a whole job, and you can disconnect the app at any time. Read [how to connect an AI app](apps/web/public/ai-guide.md#connect-an-ai-app). If you're moving from Wave, your AI can [bring your expenses and receipts over](apps/web/public/leaving-wave.md).

## Where your data goes

There are no analytics, ads or trackers in the app. This is what leaves your device, and when:

| When you                              | This is sent                                       | To                                                                                                      |
| ------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Use the app                           | Currencies and dates, to look up exchange rates    | [Frankfurter](https://frankfurter.dev/)                                                                 |
| Turn on sync                          | Your email address, ledger and receipts            | Pancakemaker's server on Cloudflare, or your own                                                        |
| Ask for a sign-in email               | Your email address and that email                  | Resend, which delivers it                                                                               |
| Email a receipt                       | The whole email                                    | Pancakemaker's server on Cloudflare. If something can't be saved, Resend delivers a reply that names it |
| Turn on automatic reading of receipts | The receipt files and the names of your categories | Anthropic, whose AI reads them                                                                          |
| Connect an AI app                     | The expenses and receipts it asks for              | The company that runs that AI                                                                           |

Without sync, your ledger exists only in your browser, so download a backup now and then. Synced data isn't end-to-end encrypted: whoever runs the server could read it. If you want that to be only you, run your own.

## Run your own Pancakemaker

You can run a private copy on your own free Cloudflare account, with your own app address, sync server and database. Nothing goes through pancakemaker.com, and you don't need a domain or an email service.

**Ask your AI agent.** Paste this into Claude Code, Codex, Cursor or a similar tool:

```
Set up my own Pancakemaker on my Cloudflare account.
Clone https://github.com/momentmaker/pancakemaker if it isn't already here,
read SELF_HOSTING.md, and follow its "For AI agents" section.
Ask me before installing anything or creating anything that costs money.
```

**Or run three commands.** You need git, Node 22.12 or later and a free Cloudflare account.

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker && npm install
npm run setup
```

Setup logs you in to Cloudflare in your browser, creates everything and prints a sign-in link. Run `npm run doctor` to check on it, and `git pull && npm install && npm run setup` to update. [SELF_HOSTING.md](SELF_HOSTING.md) covers adding devices and family members, email sign-in, receipts (`--with-receipts`), the AI connection (`--with-ai`), custom domains, costs and troubleshooting.

## Contributing

Found a bug, or have an idea? [Open an issue](https://github.com/momentmaker/pancakemaker/issues/new/choose). To work on the code, read [CONTRIBUTING.md](CONTRIBUTING.md). It covers the setup, the tests and how the project is laid out.

## License

[MIT](LICENSE)
