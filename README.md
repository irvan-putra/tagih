# tagih

Local-first invoice tracker for freelancers. Create invoices, track due
dates, record partial and full payments, keep your monthly bills, and export
your records — all on your own device.

tagih is not a wallet and not connected to anything: no account, no server,
no bank or payment service integration, and no money is held or moved by
this app. It only keeps the records you type into it.

Status: early prototype.

Install: signed APKs from the
[releases page](https://github.com/irvan-putra/tagih/releases), also listed
with checksums in the [kaji gallery](https://vanipy.com/kaji/apk/).

The roadmap is the [Roadmap (not built)](#roadmap-not-built): one line per item, each pointing at its issue.

## What it does

- **Invoices**: client name, numbered invoices (`2026-001`, …), line items
  with quantity and unit price, issue and due dates, notes.
- **Statuses**: draft → sent → partially paid → paid, derived from the
  payments you record; overdue invoices show how many days they are late.
- **Payments**: record partial or full payments with a date and a note;
  each invoice shows paid vs outstanding.
- **Bills**: the bills you pay elsewhere on a cycle (apartment maintenance,
  internet, credit cards, phone), each with its next due date, a repeat rule
  (every month on a day, or every N days) and the periods marked paid. The next
  date comes from the bill's own date rather than from the calendar month, so a
  provider that moves you onto a 28-day rhythm keeps that rhythm, and a monthly
  day of 31 lands on the month's last day. The due date is the reminder: the
  list shows what is late, due today or next, and the next date can be set by
  hand for the month a provider shifts it. A bill can have no due date, an
  amount is optional and off by default, and the bills travel in the JSON
  backup.
- **Archive, not delete**: finished or cancelled invoices move to a
  recoverable archive instead of being erased.
- **Exports**: a full JSON backup (re-importable), an invoices CSV and a
  payments CSV. On Android the files land in `Download/tagih/`.
- **Currencies**: IDR, USD, SGD, EUR, JPY; amounts are stored as exact
  integer minor units.

The app works fully offline. Data lives in the app's local storage on the
device; the JSON backup is how you move it.

## Repository layout

- `web/` — the whole app as a dependency-free web page (`index.html` UI +
  `tagih.js` core). Open it in any browser to try tagih; nothing is
  uploaded anywhere.
- `android/` — an offline WebView shell around the same `web/` assets, so
  the invoice logic is a single shared implementation. The shell adds a
  small bridge that saves exports into `Download/tagih/`.
- `tests/` — node unit tests for the core (`node tests/test_tagih.js`):
  totals, statuses, overdue math, import/export round-trips, CSV shape,
  archive behavior.
- `tools/badge_icon.py` — deterministic launcher icon generator (family
  rules: rounded square, picture, numbers-only version strip).

The demo-data button in the app adds clearly fictional invoices
("PT Contoh Jaya (fiktif)", …) for trying the app out; this repository and
its release artifacts contain no real client or payment records.

## Android

Package `com.vanipy.tagih`, launcher name `tagih`, no permissions (not even
INTERNET). Signed release APKs are on the
[releases page](https://github.com/irvan-putra/tagih/releases) as
`tagih-v<version>.apk`. The trusted checksum is GitHub's per-asset digest
on each release asset; the v0.1.0 release also carries a legacy
`.apk.sha256` sidecar, kept but no longer published for new releases. The release workflow runs
the family consistency gate ([patuh](https://github.com/irvan-putra/patuh))
on the source and on the actual candidate APK bytes before publishing, and
verifies the live release afterwards.

## Roadmap (not built)

- **Quick-shortcut pill (idea).** While tagih is running, a status-bar pill (an Android 16 Live Update, degrading to a normal notification below Android 16) as a quick shortcut back into the app - handy for demos and for overdue-invoice nags - with a setting to turn it off. From the [Continue Reading pill](https://vanipy.com/kaji/continue-reading-pill/) note. Nothing built. Tracked as issue #1.
- **Coverage from the browser, measured (built).** `tools/coverage.mjs` creates an invoice through the
  page's own form, adds and deletes an item row, saves it and opens the menu in headless Chrome, then
  prints the ranges V8 executed in `web/tagih.js` and the page's inline script (53/133). The gate that
  reads the figure is not built. Tracked as issue #3.
- **The JVM side measured and gated (planned).** The unit tests and the emulator smoke, measured and
  then gated at 100 with no exclusions. Nothing built. Tracked as issue #2.

- [#2 Coverage gate at 100%, no exclusions: JVM unit tests, the ratchet, and the emulator smoke in the check list](https://github.com/irvan-putra/tagih/issues/2)

## License

[AGPL-3.0](LICENSE)

---

Built with AI assistance (Instinct and others). Not everything has been reviewed by Irvan.
