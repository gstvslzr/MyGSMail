# MyGSMail

**Version 26.01.07** · © 2026 Gustavo Salazar. All rights reserved. · By Gustavo Salazar

Local-first mail, calendar, tasks, contacts and notes in one window, modelled on **Thunderbird** (3-pane mail, unified folders, quick filter, tags, message filters, junk, collected addresses) and **Evolution** (calendar views, tasks with priority and % complete, memos, CalDAV). Built on the MyAppShell v26.11.001 dashboard template: sidebar menu with Settings submenu, Print, Help, About; Auto/Light/Dark themes; English/Español; dashboard boxes you can collapse, drag, move, maximize and resize.

## How it works

```
Browser window (app mode)  ──HTTP 127.0.0.1:8765 + session key──►  mygsmail.py (Python stdlib)
                                                                     ├── SQLite  ~/.config/MyGSMail/mygsmail.db (offline copy, FTS5 search)
                                                                     ├── IMAP / SMTP  → your mail servers (TLS)
                                                                     ├── CalDAV       → your calendar servers
                                                                     └── secret-tool  → desktop keyring (passwords)
```

* **No third-party code.** Backend uses only the Python standard library (`imaplib`, `smtplib`, `sqlite3`, `http.server`, `email`, `mailbox`). The UI is one self-contained HTML file.
* **Network:** the server listens on `127.0.0.1` only. The only outbound connections are to the IMAP, SMTP and CalDAV servers **you** configure, remote images in a message **only** after you click *Load remote content*, and a newsletter's unsubscribe address **only** when you click Unsubscribe or enable automatic unsubscribe. No telemetry, no cloud sync, no update checks.

## Requirements

- Python 3

## Install (Ubuntu 24.04 and other apt-based distros)

```bash
tar xzf MyGSMail_v26.01.07.tar.gz && cd MyGSMail_v26.01.07
bash mygsmail-setup.sh            # as yourself, not sudo
```

It copies the app to `~/Applications/Communication/MyGSMail/app`, adds `~/.local/bin/mygsmail`, an app-menu entry, and (when a systemd user session exists) a `mygsmail.service` user service so mail is checked in the background. Optional, recommended: `sudo apt install libsecret-tools` so passwords go to the GNOME keyring.

| Command | Does |
|---|---|
| `mygsmail` | start the server if needed and open the app window (Chrome/Chromium/Brave/Edge `--app`, else default browser) |
| `mygsmail --status` / `--stop` | server status / stop |
| `bash mygsmail-setup.sh check` | full check, writes `~/mygsmail-verify-report.txt` |
| `bash mygsmail-setup.sh` | update in place (data kept) |
| `bash mygsmail-setup.sh uninstall` | remove app; data kept unless you type `DELETE` |

Requirements: Python ≥ 3.10 with SQLite FTS5 (Ubuntu 24.04 ships 3.12 — fine), any modern browser.

## Features

### Mail (Thunderbird-style)
* IMAP with SSL/TLS or STARTTLS; SMTP with SSL/TLS or STARTTLS + AUTH. Multiple accounts plus **Local Folders**.
* Folder tree with special-use detection (Inbox, Drafts, Sent, Archive, Junk, Trash), non-ASCII folder names (IMAP modified UTF-7), create / rename / delete / mark all read / empty Trash & Junk.
* **Unified** All Inboxes, Unread, Starred, Drafts & Outbox, and one view per tag.
* Offline copy: last *N* messages per folder (default 500), full bodies up to a size limit (default 2 MB, larger ones on demand). Flags re-synced every run; UIDVALIDITY changes handled.
* Quick filter (Unread, Starred, Contact, Attachment), sort, full-text search (SQLite FTS5) with operators: `from:` `to:` `subject:` `is:unread|read|starred|answered` `has:attachment` `tag:` `before:YYYY-MM-DD` `after:YYYY-MM-DD`.
* Multi-select (checkbox, Ctrl/Shift+click), bulk read/unread/star/tag/move/archive/junk/delete, drag messages onto folders (Ctrl = copy), moves across accounts.
* Conversations: thread list in the reader (References / In-Reply-To).
* Reader: sandboxed body (no scripts, own CSP), **remote images blocked** until allowed per message or per sender, inline `cid:` images, attachments download, *Save as .eml*, List-Unsubscribe link, add sender to contacts, create task / event from a message.
* Tags = IMAP keywords where the server allows it; the five defaults use Thunderbird’s `$label1`–`$label5`, so both apps show the same tags.
* **Message filters**: conditions on From, To/Cc, Subject, Body, any (contains, doesn't contain, is, begins, ends, regex; match all/any); actions move, copy, tag, star, mark read, junk, delete; stop-processing; run on new Inbox mail after every sync or on any folder on demand.
* **Junk**: moves to the account's Junk folder and creates a sender rule; *Not junk* moves back to Inbox.
* Compose: rich text, reply / reply all (excludes your own addresses) / forward (original attachments included), quoting, per-account signature, Cc/Bcc, attachments (button or drag-drop, 25 MB each), recipient autocomplete (contacts + people who wrote to you), drafts (auto-save every minute and on close), **Send later** (Outbox, sent on next sync), Sent copy via IMAP APPEND (turn off for Gmail, which saves it itself), **Collected Addresses** book.
* Keyboard: `N` write · `R` reply · `Shift+R` reply all · `L` forward · `A` archive · `J`/`Shift+J` junk/not junk · `S` star · `M` read/unread · `Del`/`#` delete · `F`/`↓` next · `B`/`↑` previous · `/` search · `F5` get messages · `F1` help · `Ctrl+Enter` send · `Ctrl+S` save draft.

### Search bar (Ctrl+K)
One box in the top bar searches mail, contacts, groups, calendar, tasks and notes; Enter opens the highlighted result; *See all N mail results* lists every matching message.

### Failed sends
A message that cannot be sent is saved in **Drafts & Outbox** with the error (⚠ *Not sent*). Click it to **Resend now**, **Edit** or **Delete**, or use **Resend all failed**. Once the server accepts a message it is never sent twice.

### Folder pane
* Collapse/expand the Unified, Tags and account sections and any folder with subfolders (▾/▸, Enter, ←/→); the state is remembered.
* **⇅** menu: sort Default (special folders first), Name A→Z, Name Z→A, Most unread first, Manual; Expand all, Collapse all, Collapse subfolders.
* Drag a folder onto another folder of the same account to place it there (switches to Manual order); drag an account header to re-order accounts; folder ⋯ menu Move up / Move down, or Alt+↑/↓. Dragging *messages* onto a folder still moves them (Ctrl = copy).

### Clean spam (🧹)
Scans the selected folder (or all mail folders) and lists messages scoring at or above the threshold (default 5, Settings › General) with the reason for every point; you pick what moves to Junk and whether to add a junk rule for the sender. **The score is rule-based, not a trained filter**: server spam headers (+6), DMARC fail (+4), SPF/DKIM fail (+2 each), sender you previously marked junk (+8), scam phrases in subject (+3 each, max 6) and body (+2 each, max 4), capitals subject (+2), "!!!" (+1), display name showing a different address (+2), risky attachment such as `.exe` or `invoice.pdf.exe` (+6); a known contact or someone you wrote to (−6). Expect some misses and false positives — review before moving.

### Subscriptions & unsubscribe (📰)
* Built from the `List-Unsubscribe` / `List-Id` headers (RFC 2369). Per list: message count, last seen, method, status.
* **One-click** (RFC 8058, needs `List-Unsubscribe-Post` + HTTPS): one HTTPS POST of `List-Unsubscribe=One-Click`, certificate verified. **E-mail**: sends the `mailto:` unsubscribe message from the account that received it. **Web page only**: opened in your browser for you to finish; never automatic.
* **By default, unsubscribing also deletes the e-mail and all similar e-mail** (Settings › General, *When unsubscribing, delete similar e-mail*): same sender plus the whole sender domain and its subdomains, moved to Trash, and a rule deletes future mail from them. The domain step is skipped for shared providers (Gmail, Outlook, Yahoo, iCloud, GMX, Proton…), your own domains and your contacts' domains; starred messages, Sent/Drafts and mail from contacts are never deleted. The domain is approximated from the last two labels (three for `co.uk`/`com.mx`-style names) — no public-suffix list. **Keep** a list so automatic mode leaves it alone.
* **Automatic mode** (default **Off**): after each sync, new Inbox newsletters are unsubscribed once per list, one-click/e-mail only, skipping anything that scores as spam (unsubscribing from spam confirms your address), anything outside an Inbox, Keep lists and lists already handled.
* OPSEC: unsubscribing contacts the sender's server (HTTPS POST or an e-mail from your address). Nothing is sent unless you click Unsubscribe or turn automatic mode on.

### Calendar (Evolution-style)
* Day, Week (time grid, overlap lanes, now-line), Month and 30-day Agenda; click a day or an hour slot to create.
* Local calendars and **CalDAV** (Nextcloud, Radicale, Fastmail, iCloud and others that accept a password): pull with REPORT, create/update with PUT + ETag (`If-Match`), delete. A server-side change since your last sync is refused (HTTP 412) instead of overwritten.
* Repeats daily/weekly/monthly/yearly (RRULE `INTERVAL`, `COUNT`, `UNTIL`, weekly `BYDAY` are expanded for display; other RRULEs are kept and sent back unchanged).
* Reminders (VALARM) as toasts and desktop notifications while the app is open. `.ics` import/export. TZID and UTC times converted to local time.

### Tasks, contacts, notes
* **Tasks**: lists, due date, reminder, priority, status, % complete, category, linked message; smart views All / Due today / Next 7 days / Overdue / No due date / Completed; quick add `Title !1-3 @YYYY-MM-DD #category`; `.ics` (VTODO) export.
* **Contacts**: address books, Personal + Collected Addresses, favorites, vCard 3.0 import/export, write to / show mail from a contact, ＋ next to any sender/To/Cc address to add a pre-filled contact.
* **Contact groups**: create, edit (name, color, description, members), delete (contacts are kept); filter by group; *Write to group*; groups suggested in To/Cc/Bcc and expanded to their members. Groups are not exported in .vcf (vCard has no portable group format here); they are in the JSON backup.
* **Notes** (Evolution memos): colored cards, tags, pin, search.

### Import from Thunderbird and Evolution (Settings › Import › Scan this computer)
| Source | What is read | Notes |
|---|---|---|
| Thunderbird `~/.thunderbird`, Snap `~/snap/thunderbird/common/.thunderbird`, Flatpak `~/.var/app/org.mozilla.Thunderbird/.thunderbird` | `Mail/` and `ImapMail/` mbox files (incl. `.sbd` subfolders), `abook*.sqlite`, `calendar-data/local.sqlite` (events + tasks), `prefs.js` IMAP/SMTP accounts | `X-Mozilla-Status` read/replied/starred kept; deleted-but-not-compacted messages skipped |
| Evolution `~/.local/share/evolution`, `~/.config/evolution/sources` | `mail/local` Maildir++ (On This Computer), address book `contacts.db`, `calendar/*.ics`, `tasks/*.ics`, `memos/*.ics`, IMAP+SMTP account sources | Maildir flags kept; trashed (`T`) skipped |
| Files | `.mbox`, `.eml`, `.vcf`, `.ics` | via *Import file* |

Read-only: nothing is changed in Thunderbird or Evolution. Mail goes to **Local Folders › Imports**. Re-importing skips messages already present (Message-ID). Accounts come in **without passwords and disabled** — edit, enter the password, enable.

## Provider notes (checked 2026-12-03)
* **Outlook.com / Hotmail / Microsoft 365: not supported in this version.** Microsoft states that Basic (password) authentication stopped working for any Outlook.com account on September 16, 2024, and Microsoft 365 tenants generally require OAuth (Modern Auth). MyGSMail 26.01.07 has no OAuth2. Source: support.microsoft.com, KB *“Modern Authentication Methods now needed to continue syncing Outlook Email in non-Microsoft email apps.”*
* **Gmail**: Google requires OAuth for third-party apps, *with the exception of app passwords* (Google Workspace Admin Help, *“Transition from less secure apps to OAuth”*). Personal accounts with 2-Step Verification can create an app password; a Workspace admin can block this. Set *Save a copy in Sent* to *No*.
* **Yahoo, iCloud, Fastmail**: use an app password from the provider's security page.
* **Proton Mail**: through Proton Mail Bridge on this computer (preset 127.0.0.1:1143 / 1025, STARTTLS). Certificate checks are relaxed **only** for 127.0.0.1/localhost servers so Bridge's self-signed certificate works; every remote server gets full certificate and hostname verification.

## Usage

<!-- MGP-TODO: how to use it: main actions and options (a screenshot helps) -->

## Security / OPSEC summary
* Server bound to `127.0.0.1`; `Host` header must be `127.0.0.1`/`localhost` (DNS-rebinding guard); every `/api` call needs the per-launch 192-bit session key (`session.json`, mode 600); cross-origin POSTs refused.
* Data folder mode 700, database 600. Passwords: GNOME keyring via `secret-tool` when installed, else `secrets.json` (600, **not encrypted** — install `libsecret-tools` to avoid this). Backups never include passwords.
* Message HTML: dangerous tags/attributes stripped server-side, then shown in a sandboxed iframe without script permission and with its own CSP (`script-src 'none'`, images `data:` only until you allow remote content). `javascript:` links neutralised. Replies strip remote images and styles from the quote.
* No credentials in code. Nothing is sent anywhere except your configured servers.

## Known limits (26.01.07)
OAuth2 sign-in · POP3 · Exchange/EWS/ActiveSync · CardDAV · S/MIME and OpenPGP · IMAP IDLE push (polling every 1–60 min instead) · recurring-event exceptions (edits apply to the whole series) · message list is flat with a thread count (conversation shown in the reader) · Bayesian junk scoring (rules only) · reminders fire only while the app window is open.

## Files
```
MyGSMail_v26.01.07/
├── README.md  CHANGELOG.md  INSTALL.txt  mygsmail-setup.sh
└── app/
    ├── mygsmail.py        backend (single file, stdlib only)
    ├── mygsmail           launcher (bash)
    ├── web/index.html     built UI (single file)    web/icon.svg
    ├── src/               UI sources: shell.html + 01-…09-*.js
    ├── build.py           src/ → web/index.html
    └── tests/test_mygsmail.py
```
Rebuild the UI after editing `src/`: `python3 app/build.py`. Run tests: `python3 -m unittest discover -s app/tests -v`.
Environment overrides: `MYGSMAIL_HOME` (data folder), `MYGSMAIL_PORT` (default 8765), `MYGSMAIL_BROWSER`, `MYGSMAIL_SECRETS=file`.

## Test report (what was actually run)
Verified in a Linux container on 2026-12-03:
* **IMAP/SMTP** against a real **Dovecot 2.3.21** (IMAPS 993-style, SPECIAL-USE, MOVE, UIDPLUS) and an **aiosmtpd** SMTP server with STARTTLS + AUTH: account test, folder sync incl. a non-ASCII folder name, flag sync, search operators, threads, star/read/tag, junk (+ auto rule), archive, filters (tag + move), cross-account move to Local Folders, delete to Trash, send with attachment from the API and from the UI (autocomplete, draft save, send, draft removed), Sent copy appended and re-synced, Answered flag set on the original.
* **CalDAV** against **Radicale**: pull with `TZID=America/New_York` conversion and VALARM, create, update, delete, ETag conflict (412) refused without changing local data, escaped text round-trip.
* **Import** from synthetic but format-accurate Thunderbird and Evolution fixtures (mbox + `X-Mozilla-Status`, `.sbd` subfolders, `abook.sqlite`, `calendar-data/local.sqlite`, `prefs.js`, Maildir++, `contacts.db`, `.ics` calendars/tasks/memos, `.source` files), re-import de-duplication, file upload import.
* **UI** in Google Chrome (headless, 1440×900 and 390×844 mobile): every view, light/dark, English/Spanish, no console errors; remote image blocked by CSP until allowed.
* **Security**: API without key → 401, wrong key → 401, foreign Host → 403, cross-origin POST → 403.
* **26.01.07 additions** against the same Dovecot/SMTP setup plus a local HTTPS endpoint: one-click POST received with body `List-Unsubscribe=One-Click`, mailto unsubscribe delivered via SMTP, web-page-only reported as manual, purge moved messages to Trash and created delete rules; automatic mode unsubscribed a new newsletter and skipped a spam-flagged one; spam scan scored the scam message 23 and the `invoice.pdf.exe` message 6 and moved them to Junk; folder collapse/sort/drag order checked in Chrome and through the API; 18 unit tests pass.
* **Installer** as a non-root user: install, check (all ✔), launcher start, uninstall keeping data. 18 unit tests pass.

**Not verified:** real Gmail/Yahoo/iCloud/Fastmail/Proton accounts (no credentials here), real Thunderbird/Evolution profiles on your machine (the readers are written to tolerate schema differences, but real profiles may still differ from the fixtures), the GNOME-keyring path (`secret-tool` was not available in the test container; the file fallback was used), the systemd user service (no user systemd session in the container), Firefox.

## License

Released under the MIT license. See [LICENSE](LICENSE).
