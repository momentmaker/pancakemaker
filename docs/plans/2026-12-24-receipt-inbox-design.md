# Receipt inbox

Part 5, the last one, of the roadmap in `2026-12-22-receipts-design.md`.

## Problem

Many receipts arrive by email. Today a person has to save the file, open Pancakemaker and add it there. A receipt without a file, where the email itself is the receipt, has to be printed to a PDF first. On an iPhone, a web app also can't appear in the Share menu.

The goal is one address that a person can send any receipt to. It then waits in **Receipts to review**, like one added in the app.

## Goals

- Forward an email to `receipts@pancakemaker.com`, or use Share → Mail on a phone, and the receipt is in the tray.
- No setup. The address a person signs in with is the one that works.
- A stranger can't put receipts in a person's account.
- A known sender always learns when something wasn't saved.
- Nothing becomes an expense before the person confirms it.

## Not in this part

- **Other sender addresses.** Only the address of the account works. A list of extra addresses can be added later.
- **Automatic forwarding.** A mail filter keeps the shop as the sender, so its mail doesn't match an account. A private address for each person could solve that later.
- **Attached emails,** as "Forward as attachment" makes them. The person forwards them one at a time.
- **Pancakemaker in Android's Share menu.** Share → Mail works there too.
- **Self-hosted copies.** The code is the same, but the setup tool doesn't turn it on. Most copies have no domain that can receive email.

## Sending a receipt

`receipt@pancakemaker.com` works the same as `receipts@pancakemaker.com`. The app shows only `receipts@`.

| The person                                   | What they get                          |
| -------------------------------------------- | -------------------------------------- |
| Forwards an email with a PDF attached        | The PDF                                |
| Forwards an email with three files attached  | Three receipts                         |
| Forwards an email that is itself the receipt | The email as a PDF                     |
| Shares photos from the phone through Mail    | One receipt for each photo             |
| Sends one email to both addresses            | Each receipt once                      |
| Forwards the same email again on another day | Another receipt, which they can remove |

There is no reply when everything was saved, because the receipts show up in the app.

## Who can send

An email is accepted only if both are true, in this order:

1. **The sender is proven.** Cloudflare checks every email and records the result. DMARC has to pass, which ties the visible From address to the domain that sent the email.
2. **The From address belongs to an account.** It has to be the same address, ignoring capital letters.

Everything else is dropped without an answer. An answer could tell a stranger who has an account, and a faked sender would make us write to someone who never wrote to us.

The rules for reading Cloudflare's result:

- Only the first `Authentication-Results` header counts, and only if it is from `mx.cloudflare.net`. The sender could have written any other.
- It is read from the original message, because the Worker's `headers.get` joins all of them into one.
- A missing or unclear result counts as not proven.
- The result has to name the domain of the From address.
- An email needs exactly one From address.

On 2026-12-24, Gmail, iCloud, Outlook, Yahoo, Fastmail and Proton all published the DMARC record this needs. A person with their own domain may have to add one. Settings says so, because such emails are dropped without an answer.

## What counts as a receipt

In order:

1. **Every attached PDF and picture.** The type comes from the file's content, not its name. JPEG, PNG, WebP and HEIC pictures work.
2. **Every picture in the text of the email that is as large as a photo:** at least 640 by 480 pixels, either way up. Some mail programs put photos and screenshots there instead of attaching them.
3. **The email itself,** only if step 1 found nothing. If step 2 found something, the text also needs a number in it, as every receipt has. So a hotel's bill with a large picture is saved, and "Sent from my iPhone" isn't.

Smaller pictures and animations in the text, such as logos, belong to the email and aren't receipts. If the email is saved as a PDF, they are in it. A HEIC picture is always a receipt of its own, because it's a photo and the browser that makes the PDF can't show it. An attached picture smaller than 300 by 300 pixels is skipped too, because it's probably a logo from a signature. A long, narrow receipt isn't.

Other files, such as calendar entries or Word files, are ignored.

One case isn't covered: an email that is the receipt but has another PDF attached, such as the shop's terms. The person gets the attached PDF, and has to print the email to a PDF as today.

### Pictures

They get the treatment the app gives them: at most 2,000 pixels on the longer side, JPEG, and about 500 KB. Cloudflare Images does this on the server. It also reads the HEIC photos of iPhones, which the app can't do in every browser.

### PDFs

They are stored unchanged, up to 5 MB each, as in the app.

### An email as a PDF

Cloudflare Browser Run prints it. The page starts with the From, date and subject of the email, then shows its content.

- Scripts are off, and the page may not load anything from the internet. So a shop can't see that the email was opened, and an email can't make our browser visit an address.
- Pictures that came with the email are shown. Pictures that it would load from the internet are missing, usually the logo.
- An email with only text is shown as text.
- The result isn't cached.

## In the app

- **Receipts to review** says under its title: `Or email them to receipts@pancakemaker.com from a@example.com`, with the person's own address. The address opens a new email. After the first one, the phone suggests it.
- **Settings, Receipts** says the same, with a **Copy** button and the note about own domains.
- An emailed receipt has the subject as its description, without `Fwd:` or `Re:`. The tray shows it until a vendor is known, so that ten new receipts aren't all called "New receipt".
- Both texts appear only if the server says that it has an inbox address.

Reading the receipt works as for any other. If **Read receipts automatically** is on for the device, it's read when the person opens it. If it's off, it isn't sent to Anthropic. The server never reads an emailed receipt by itself.

A connected AI sees emailed receipts in the tray and can put them on expenses, as with those added in the app.

## Limits

| What                               | Limit                                                        |
| ---------------------------------- | ------------------------------------------------------------ |
| One email                          | 25 MB, set by Cloudflare                                     |
| Files from one email               | 20                                                           |
| Emails from one person             | 50 in 24 hours                                               |
| Pictures from one person           | 100 a day                                                    |
| Emails made into PDFs, one person  | 50 tries a day                                               |
| Emails made into PDFs, all persons | 300 tries a day, about the paid plan's 10 free hours a month |
| Storage                            | The person's normal limit                                    |

## When something fails

| What                                                                              | What happens                                                                  |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| No file and no text                                                               | Reply: no receipt found                                                       |
| Some files are too large, unreadable or more than 20                              | The others are saved. Reply: which ones weren't, and why                      |
| Storage is full                                                                   | Reply: what wasn't saved                                                      |
| Over 50 emails in 24 hours                                                        | One reply that this and later ones aren't saved until the next day            |
| Storing or making the PDF fails, or a daily limit for pictures or PDFs is reached | The email is refused for now. The sender's mail service tries again by itself |
| It still fails after the mail service gives up                                    | That service tells the person that the email wasn't delivered                 |
| An email over 25 MB                                                               | Cloudflare refuses it, and the sender's mail service says so                  |

Replies are short and go through the service that sends sign-in codes, from the same `noreply@` address, and only to the address of the account. Automatic emails, such as out-of-office notes, never get one. If a reply can't be sent, the receipts that were saved stay saved.

### The same email twice

A mail service may deliver an email again if it isn't sure that it arrived, and an email to both addresses arrives twice. So each accepted email gets a row in a new table, `inbox_emails`. Its ID is made from the account and the parts of the email that don't change on the way.

- An email that is done is skipped.
- While one copy is being worked on, another is refused for now. After 10 minutes the work counts as given up.
- The IDs of the receipts are made from the ID of the email and the content of the file, so a second try finishes the first one and adds nothing twice.

The table also gives the count for the daily limit. It holds the ID, the account, the times and whether the email was over the limit, not the sender, subject or content. The daily clean-up erases rows after 30 days.

## Privacy

- The email isn't kept. Only the receipts and the subject are.
- Our logs never contain addresses, subjects or file names.
- Cloudflare receives the emails and keeps a log of them, with details such as the sender, in the site's Cloudflare account. Replies go through Resend, as sign-in codes do.
- The subject and the content are text that a shop wrote. The app shows them as text, and connected AIs are already told not to follow instructions in them.

## How it's built

The Worker that serves the API also gets the emails, because it has the database, the file storage and the rules for receipts.

| Part                 | Does                                                                           |
| -------------------- | ------------------------------------------------------------------------------ |
| Sender check         | From a parsed email to a proven address, or nothing. Pure                      |
| Receipts in an email | From a parsed email to its files, or the email itself. Pure                    |
| Picture preparation  | Size and type through Cloudflare Images                                        |
| Email to PDF         | Builds the safe page. Pure, apart from the call to Browser Run                 |
| Inbox record         | The table above: start, finish, give up, count                                 |
| Saving               | Stores the file with `storeReceiptFile`, then adds the receipt to the sync log |
| Reply                | Chooses the text and sends it                                                  |
| The email handler    | The steps in order                                                             |

- **The receipt row** is made by one function in the ledger package, used by the app, the AI connection and the inbox, so that they can't differ.
- **Devices** get it with their next sync. They need no update to receive it.
- **`postal-mime`** (no dependencies, made for Workers) reads the emails. Their format has too many rules to do it by hand.
- **The config that the app already asks for** gets the inbox address, or null. It comes from a new `INBOX_ADDRESS` setting of the server.

Other ways that were considered:

- **A private address for each person** would allow automatic forwarding and any sender. But it's a long address to look up and keep secret, and anyone who learns it can fill the tray.
- **An Apple Shortcut** would put Pancakemaker in the Share menu of the iPhone, but every person has to install it and connect it to their account.
- **Keeping the email as text** instead of a PDF would need no browser, but the result doesn't look like a receipt, and the app, the scan and the Tax Pack would need a new file type.

## Turning it on

Each step that changes the Cloudflare account or the domain needs the owner's OK at that time.

1. **A trial** on a temporary Worker, deleted afterwards, answers what can't be tested locally: HEIC photos, the PDF of a real layout, that nothing is loaded from the internet, names in other scripts, and whether the largest emails fit in memory.
2. **A newer compatibility date** for the Worker, from 2025-02-01 to at least 2026-03-24, which Browser Run needs, with a newer Wrangler. This changes how the whole Worker runs, so it's a change of its own, released and checked before the inbox.
3. **The release** with `INBOX_ADDRESS` not set. Nothing shows in the app. If the deploy token may not use Images or Browser Run, the deploy is refused and changes nothing. Then the owner adds the permission and it runs again.
4. **Email for the domain.** Cloudflare adds MX, SPF and DKIM records to `pancakemaker.com`, which has no MX or SPF record today. Sign-in emails use records of their own under `send.` and `resend._domainkey.`, so they shouldn't be affected. One is sent and checked right after.
5. **Two rules** that send `receipts@` and `receipt@` to the Worker. Mail to any other address of the domain is refused. It can't be delivered today either.
6. **Real emails** from the owner's phone.
7. **`INBOX_ADDRESS` set** in a second release, which shows the address to everyone. The README and the AI guide describe the inbox from then on.

To turn it off, the two rules are switched off. Nothing else depends on them.

Receiving emails is free. Pictures cost nothing up to 5,000 conversions a month, with one to three for each picture. After that, Cloudflare refuses them until the next month, unless the account has the paid Images plan at $0.50 per 1,000. An email with a picture is then refused for now, like any other failure. PDFs are included up to 10 browser hours a month, then $0.09 an hour.

## Testing

- **Sender check:** pass, fail, none and missing; a second header below Cloudflare's; a header from another server; folded lines; capital letters; two From addresses; an address that only looks like the account's.
- **Receipts in an email:** emails shaped like those of iPhone Mail, Gmail and Outlook, with made-up content: a forwarded PDF, photos, a layout with logos, a signature with a logo, only text, nothing at all, a wrong file name or type, 21 files.
- **Email to PDF:** scripts, forms, links to pictures and styles, and text with HTML in it.
- **Twice:** the same email again after success, after a failure at each step, and while the first is still being worked on.
- **Limits and replies:** each row of the table of failures, one reply for each email, none for strangers and automatic emails.
- **The whole way:** an email into the handler, then a sync, and the receipt is in the tray of a device and visible to a connected AI.
- **By hand before step 7:** a forwarded receipt with a PDF, one without, a photo shared from the iPhone, a file from the Files app, and an email from an address without an account.
