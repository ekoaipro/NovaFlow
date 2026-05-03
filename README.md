# NovaFlow

**A dual-power Chrome / Brave extension for WhatsApp Web.** Organise audiences (groups), export participant lists in five formats, and broadcast text messages — single or bulk — straight from a Manifest V3 popup.

> NovaFlow is **not** affiliated with, endorsed by, or sponsored by Meta Platforms, Inc. or WhatsApp LLC. "WhatsApp" is a trademark of WhatsApp LLC. NovaFlow is an independent userland tool that operates inside `web.whatsapp.com` using the open-source [`@wppconnect/wa-js`](https://www.npmjs.com/package/@wppconnect/wa-js) library.

- **Version:** 1.0.0
- **License:** MIT — see [LICENSE](LICENSE)
- **Third-party notices:** [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- **Tested on:** Chrome 120+ and Brave 1.60+ (Chromium 120+)

---

## About this project

NovaFlow is a **browser-side productivity layer for WhatsApp Web**. It lives entirely inside your own browser tab and uses the same DOM and JavaScript runtime that the official `web.whatsapp.com` client already exposes — there is no separate server, no cloud account, and no data ever leaves your machine.

It exists to solve two everyday frustrations that WhatsApp Web's stock UI does not:

1. **You can see your group members, but you cannot get them out.** WhatsApp Web shows the list, but there is no "Export to CSV" button. NovaFlow adds one — plus JSON, vCard, Excel and printable PDF — so you can move that contact data into a CRM, a phonebook, a spreadsheet, or simply a backup file.
2. **You often need to send the same message to many people, but the only built-in option is a Broadcast List, which silently fails for non-saved contacts and caps at 256 recipients.** NovaFlow lets you load a CSV / Excel / JSON file of recipients (up to 400 per batch) and sends each message as a normal one-to-one chat, with a configurable delay between sends so you respect WhatsApp's pacing.

It is intentionally **scoped small**: one popup, two tabs, no telemetry, no auto-updates outside the Chrome Web Store channel. If you can run an unpacked extension in Chrome, you can run NovaFlow.

### Who it is for

- Community managers, cohort leads, event organisers and small-business operators who use WhatsApp as their primary channel and need a way to **export** members or **broadcast** updates without paying for a full-blown bulk-WhatsApp SaaS.
- Power users who want their WhatsApp data **on their own disk** in open formats they can grep, diff, or import elsewhere.
- Developers who want a small, readable example of an MV3 extension that bridges an isolated content script to a page-world library (`@wppconnect/wa-js`) over `postMessage`.

### Who it is not for

- Cold outreach, spam, scraping strangers, or any messaging without prior consent. WhatsApp's Terms of Service and the Chrome Web Store Developer Program Policies both forbid this — NovaFlow's 400-recipient cap and per-message delay exist specifically to make abusive use uncomfortable. Please don't try to remove them.

### How it works (in one paragraph)

When you click **Connect**, NovaFlow injects a tiny script into the WhatsApp Web page that loads the open-source [`@wppconnect/wa-js`](https://github.com/wppconnect-team/wa-js) library. That library hooks into WhatsApp's own webpack runtime to expose a typed JavaScript API (`WPP.chat.sendTextMessage`, `WPP.group.getParticipants`, etc.). The popup speaks to that page-world script through a `postMessage` bridge brokered by an MV3 content script. Nothing is automated without your click — every send and every export is initiated by a button in the popup.

---

## Features

### Broadcast tab

- **Single send** — fire one text to a chat id (`…@c.us`, `…@lid`, or `…@g.us`).
- **Bulk from file** — load `.csv`, `.xlsx`, `.xls`, `.json`, or `.txt` and send the same message to every recipient. Configurable per-message delay (400 – 60,000 ms). Stop button mid-run.
- **Smart id parsing** — accepts raw digits with country code (e.g. `919059362699`), full WhatsApp ids, or Audiences-export rows with `wa_id` / `phone_number` columns. De-duplicates automatically.
- Up to **400 recipients per file** (`MAX_BULK_RECIPIENTS`), enforced client-side to discourage spammy use.

### Audiences tab

- **Auto-load groups** when a logged-in WhatsApp Web tab is detected.
- **Searchable multi-select combobox** with chips — type to filter, click to add, × or backspace to remove.
- **Export contacts from selected groups** with admin include/exclude toggle.
- **Five export formats:**
  - **CSV** — spreadsheet-friendly
  - **JSON** — full record (used by Bulk-from-file as input)
  - **vCard (.vcf)** — bulk-import into a phone address book
  - **Excel (.xlsx)** — preserves formatted phone numbers
  - **PDF** — printable table via `jspdf` + `jspdf-autotable`
- **Preview pane** with live row count and copy-to-clipboard.

### Connection / status

- Live banner shows whether you're on WhatsApp Web, signed in, and bridge-ready.
- One-click "Connect" handshake re-uses an existing tab; "Open WhatsApp Web" launches one if needed.

---

## Use cases

- **Community managers** — pull a CSV / vCard of all members of a community group to import into a CRM or phonebook.
- **Educators & cohort leads** — export a class group, then bulk-send a class-wide reminder using a delay that respects WhatsApp rate limits.
- **Event organisers** — turn each event group into a contact list, then PDF-print it for offline check-in.
- **Small-business support** — drop a curated `.xlsx` of opt-in customers into Bulk-from-file and send order updates with a 2 – 5 s pacing.
- **Personal backup** — periodically export your WhatsApp groups so member contact details aren't trapped behind WhatsApp's UI.
- **Auditors / data exports** — JSON export captures `wa_id`, `phone_number`, country code, saved name, public name, business flag, admin flag and source group — useful for one-off reconciliation.

> **Use responsibly.** Only message contacts who have consented. Mass unsolicited messaging may violate WhatsApp's Terms of Service and the Chrome Web Store Developer Program Policies. NovaFlow caps bulk size and adds delays specifically to discourage abuse — please don't fight those guard rails.

---

## Quick start

```bash
git clone <your-repo-url> NovaFlow
cd NovaFlow
npm install
npm run build
```

Then in **`chrome://extensions`** (or `brave://extensions`):

1. Toggle **Developer mode** on.
2. Click **Load unpacked**.
3. Pick the `NovaFlow/dist` folder.
4. Pin the NovaFlow icon to the toolbar.
5. Open `https://web.whatsapp.com`, sign in, click the NovaFlow icon, hit **Connect**.

---

## Project structure

```
NovaFlow/
├── injected/               Page-world bridge that loads @wppconnect/wa-js
│   └── entry.ts
├── src/                    Isolated-world content script + background worker
│   ├── background.ts
│   ├── content-script.ts
│   ├── participantRow.ts   Row normaliser shared by export formats
│   └── protocol.ts         postMessage envelope types
├── ui/                     Vue 3 popup
│   ├── App.vue
│   ├── bulkRecipientImport.ts   CSV / JSON / XLSX / TXT → BulkRecipient[]
│   ├── participantExport.ts     CSV / JSON / VCF / XLSX / PDF emitters
│   ├── main.ts
│   ├── styles.css
│   └── vite.config.ts
├── public-ext/             Static assets copied into the bundle
│   ├── icons/icon.png
│   └── _locales/en/messages.json
├── scripts/                Node build helpers
│   ├── clean.mjs
│   └── write-manifest.mjs  Generates dist/manifest.json
├── docs/
│   ├── CWS_SUBMISSION.md   Chrome Web Store permission justifications
│   └── privacy-policy.html
├── dist/                   Build output — gitignored, what you load unpacked
├── package.json
├── tsconfig.json
├── LICENSE
├── THIRD_PARTY_NOTICES.md
└── README.md
```

---

## Architecture

NovaFlow uses the standard MV3 three-world separation:

| World            | File(s)                          | Role                                                                 |
|------------------|----------------------------------|----------------------------------------------------------------------|
| Background SW    | `dist/background.js`             | Tab detection, badge, message routing.                               |
| Content script   | `dist/content-script.js`         | Isolated world. Injects `injected.js` and brokers `postMessage`.    |
| Page-world IIFE  | `dist/injected.js`               | Loads `@wppconnect/wa-js`, exposes `WPP.*` and a typed bridge.       |
| Popup            | `dist/index.html` + `popup.js`   | Vue 3 UI. Talks to the content script over `chrome.runtime` messages.|

Bridge requests (`PageRequest` in `src/protocol.ts`) include `ping`, `waitReady`, `getLoginState`, `listGroups`, `getParticipants`, and `sendText`.

---

## Build scripts

| Command              | What it does                                                                |
|----------------------|------------------------------------------------------------------------------|
| `npm run build`      | Cleans `dist/`, builds injected + extension + popup, writes `manifest.json`. |
| `npm run build:injected`  | esbuild `injected/entry.ts` → `dist/injected.js` (IIFE, page-world).    |
| `npm run build:extension` | esbuild `src/background.ts` and `src/content-script.ts` → `dist/`.      |
| `npm run build:ui`        | Vite build of the Vue popup → `dist/index.html` + `popup.js`.           |
| `npm run watch`           | Re-bundle the extension scripts on save (popup not watched).            |

After building, the loadable extension lives entirely under `dist/`.

---

## Permissions

Declared in `dist/manifest.json` (generated by `scripts/write-manifest.mjs`):

| Permission         | Why NovaFlow needs it                                                              |
|--------------------|-------------------------------------------------------------------------------------|
| `storage`          | Per-session UI state (selected groups, last export format).                        |
| `activeTab`        | Detect when a WhatsApp Web tab is focused.                                         |
| `clipboardWrite`   | "Copy preview" button copies export rows to the clipboard.                         |
| `scripting`        | Programmatically (re-)inject the content script after a tab navigation.            |
| `host_permissions` | `https://web.whatsapp.com/*` only — no other origin is touched.                    |

NovaFlow makes **no network requests** of its own. All data stays between WhatsApp Web and your browser.

---

## Packaging for the Chrome Web Store

1. `npm run build`.
2. Zip the **contents** of `dist/` (so `manifest.json` sits at the zip root — not inside a `dist/` folder).
3. Host `docs/privacy-policy.html` at a public HTTPS URL and paste that URL in the dashboard.
4. Use `docs/CWS_SUBMISSION.md` as the source of truth for permission justifications and data disclosure.
5. Manifest description (`__MSG_appDesc__` in `public-ext/_locales/en/messages.json`) must stay **≤ 132 characters**.

---

## Compatibility notes

- WhatsApp Web ships frequent webpack reshuffles that break userland integrations. NovaFlow pins `@wppconnect/wa-js` to a known-good stable build (`4.0.0`). If features regress after a WhatsApp Web update, bump `wa-js` first.
- Brave ≈ Chromium for extension purposes; the same `dist/` works in both. Brave Shields don't need to be lowered for `web.whatsapp.com`.
- The popup tries hard to detect "logged in" via DOM **and** localStorage **and** the `WPP` API surface, so it should be resilient to small WA Web reskins.

---

## Contributing

Issues and PRs welcome. Before submitting:

```bash
npm run build      # must build clean
```

Style:
- TypeScript strict mode — no `any` without justification.
- Vue 3 SFC `<script setup lang="ts">` for new popup components.
- No new runtime deps without a sentence on why an existing one won't do.

---

## License

MIT — see [LICENSE](LICENSE). Third-party libraries retain their own licences; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
