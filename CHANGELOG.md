# MyGSMail changelog

## 26.01.07 — 2026-12-03

### Added
- **Search bar** in the top bar (click it or press **Ctrl+K**): searches mail (full text, same operators as the mail search), contacts, groups, calendar events, tasks and notes at once, with matches highlighted. ↑/↓ and Enter open a result: a message opens in the reader, a contact or group opens in Contacts, an event, task or note opens in its editor. *See all N mail results* shows every matching message from all folders.
- **Failed sends are kept and can be resent.** If sending fails (server unreachable, sign-in refused, recipient rejected…), the message is saved automatically in **Drafts & Outbox** with the error, marked ⚠ *Not sent*, and the Write window stays open showing the error. From Drafts & Outbox: click the message › **Resend now**, **Edit** or **Delete**, or **Resend all failed**. A resend that fails again stays in Drafts with the new error. Outbox items that fail can now be sent individually (**Send this now**).

### Fixed
- Before this version, a failed send was only shown in the Write window and was not saved anywhere unless you saved the draft yourself.
- A queued Outbox message whose Sent copy could not be saved was left in the Outbox and could be sent twice; once the mail server accepts a message it is now always removed from the Outbox.

## 26.01.06 — 2026-12-03

### Added
- **Contact groups** (like Thunderbird mailing lists / Evolution contact lists), in a new *Groups* section of the Contacts view:
  - **Create** with ＋: name, color, description and members (searchable checklist with *Select shown* / *Clear shown*). Names must be unique (not case-sensitive).
  - **Edit** from the group's ⋯ menu, right-click, or the *Edit* button above the member list — rename, recolor, change members.
  - **Delete** from the ⋯ menu, the bar above the list or the edit dialog (with confirmation). Deleting a group never deletes its contacts.
  - Click a group to list only its members; *New contact* while a group is open adds the new person to that group.
  - **Write to group** fills To with every member who has an e-mail address. Typing a group name in To/Cc/Bcc suggests "👥 Group · N members" and inserts all members.
  - Contact card shows the person's groups; *Groups ▾* toggles membership or creates a new group with that person.
  - Groups are included in the full backup and restore. Deleting a contact removes it from its groups.

## 26.01.05 — 2026-12-03

### Added
- **Add to Contacts from a message**: a small ＋ next to the sender and each To and Cc address in the reader. It opens the contact card pre-filled: display name, first and last name (handles "Last, First" and accents), e-mail, Personal address book, and a note with the message subject and date. When there is no display name and the address looks like `first.last@`, the name is suggested from it (editable). Saving it removes the auto-collected duplicate. People already in an address book show 👤 instead, which opens their card in Contacts. Your own addresses show no icon.

## 26.01.04 — 2026-12-03

### Added
- **Progress gear**: a spinning ⚙ in the bottom-right corner with the action and number of messages (for example "Deleting… (12)") while MyGSMail processes mail — delete, move, archive, junk, tag/read changes, Clean spam scan and clean, unsubscribe and cleanup, empty folder, filters, Get messages (shows account / folder being synced), send and Outbox, calendar sync, import, backup, connection test. The status bar shows ⚙ as well. It appears after 0.2 s, so instant actions do not flicker, and shows "(+N)" when several run at once. With the system's *reduce motion* setting on, the gear is shown without spinning.

## 26.01.03 — 2026-12-03

### Changed
- **Unsubscribe deletes similar e-mail by default** (new setting *When unsubscribing, delete similar e-mail*, On by default; the checkbox in the Unsubscribe dialogs starts ticked). "Similar" = the same sender plus the whole sender domain including subdomains (e.g. `*@shop.example`, `news.shop.example`), moved to Trash, plus a filter rule that deletes future mail from that sender or domain. Applies to automatic unsubscribe too.
- Safety rules: the domain-wide step is skipped (sender only) for shared mail providers (Gmail, Outlook/Hotmail, Yahoo, iCloud, GMX, Proton, AOL and others), for your own account domains and for domains of people in your address books. Starred messages, Sent/Drafts/Outbox and mail from your contacts are never deleted. Each dialog shows exactly what will be deleted (`*@domain` or the single address, and why).

## 26.01.02 — 2026-12-03

### Added
- **Clean spam** (🧹 in the Folders header, or a folder's ⋯ menu): scans one folder or all mail folders and lists messages at or above the spam score threshold (default 5, Settings › General), with the reasons for each score. You choose which to move to Junk; optionally block those senders with a junk rule. The score is rule-based, not a trained filter: server spam headers (X-Spam-Flag/Status), SPF/DKIM/DMARC failures, senders you marked junk, scam phrases (English/Spanish), capitals and "!!!" subjects, mismatched display address, risky attachments (.exe, .scr, .js, double extensions); known contacts and people you wrote to lower it.
- **Subscriptions & unsubscribe** (📰 in the Folders header, or the banner on a newsletter): lists senders with a List-Unsubscribe header. Unsubscribe uses RFC 8058 one-click (one HTTPS POST) or an unsubscribe e-mail from your account; senders that only offer a web page open in your browser to finish. Optional: move existing messages to Trash and delete future ones (filter rule). **Keep** marks a list you want.
- **Automatic unsubscribe** (Settings › General, default Off): after each sync, new Inbox newsletters are unsubscribed once per list using one-click or e-mail only. Skipped: messages scoring as spam, messages outside an Inbox, web-page-only senders, lists marked Keep or already handled.
- **Folder pane**: collapse/expand Unified, Tags, each account and every folder with subfolders (remembered); sort folders by Default, Name A→Z, Z→A, Most unread or Manual; drag folders to re-arrange within an account and drag account headers to re-order accounts; Move up/Move down in the folder menu and Alt+↑/↓; Expand all / Collapse all / Collapse subfolders; ←/→ collapse/expand the focused folder. Collapsed items show the unread total of what they hide.

### Changed
- New app icon: blue mail envelope (SVG plus 256/128/48 px PNG for docks that ignore SVG).
- Database gains columns for list and spam headers and a subscriptions table; added automatically on first start. Messages stored by 26.01.01 are analysed the first time you open Subscriptions or Clean spam.

## 26.01.01 — 2026-12-03

### Added
- **Mail (Thunderbird-style):** IMAP (SSL/TLS, STARTTLS) and SMTP accounts plus Local Folders; 3-pane layout (vertical or classic); unified All Inboxes / Unread / Starred / Drafts & Outbox / tag views; special-use folder detection and non-ASCII folder names; offline copy with full-text search and operators (`from:` `to:` `subject:` `is:` `has:attachment` `tag:` `before:` `after:`); quick filter; multi-select bulk actions; drag-to-folder move/copy, also across accounts; conversations in the reader; tags as IMAP keywords (defaults = Thunderbird `$label1`–`$label5`); message filters; junk with sender rules; archive; remote content blocked by default with per-message and per-sender allow; attachments; save as .eml; List-Unsubscribe.
- **Compose:** rich text, reply / reply all / forward with original attachments, quoting, signatures, Cc/Bcc, attachments (button or drag-drop), recipient autocomplete, drafts with auto-save, Send later (Outbox), Sent copy, Collected Addresses.
- **Calendar (Evolution-style):** day / week / month / agenda; local and CalDAV calendars (REPORT, PUT with ETag, DELETE; 412 conflicts refused); repeats; reminders; .ics import/export.
- **Tasks, contacts, notes:** task lists with priority, status, % complete, due date, reminder, quick-add syntax and smart views; address books with vCard import/export; colored, taggable, pinnable notes (memos).
- **Import from Thunderbird and Evolution:** local and cached mail, address books, calendars, tasks, memos and account settings (without passwords); .mbox/.eml/.vcf/.ics files.
- **Shell (MyAppShell v26.11.001):** dashboard boxes (accounts, unread mail, agenda, tasks, notes, quick actions) with collapse, drag-swap, move, maximize, resize; Settings submenu; Print; Help; About; Auto/Light/Dark; English/Español; keyboard shortcuts.
- **Security:** 127.0.0.1-only server, per-launch session key, Host and Origin checks, sandboxed message rendering with its own CSP, desktop keyring for passwords (libsecret) with a 0600 file fallback.
- **Linux installer** (`mygsmail-setup.sh install|check|uninstall`), launcher, app-menu entry, systemd user service, unit tests.
