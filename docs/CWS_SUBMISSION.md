# Chrome Web Store — submission notes (NovaFlow)

Use this as a draft for the developer dashboard. Replace bracketed fields before submit.

## Single purpose

NovaFlow helps users who manage **WhatsApp Web** sessions to (1) send a text message to a chat identified by its WhatsApp id and (2) export group participant ids to CSV for offline use in spreadsheets.

## Permission justifications

| Permission          | Why NovaFlow needs it |
| ------------------- | ---------------------- |
| `storage`           | Save optional UI drafts (e.g. last chat id / message) locally on the device. |
| `activeTab`         | Resolve the relevant browser tab when invoking extension actions. |
| `clipboardWrite`    | Allow the “Copy CSV” action from the popup. |
| `scripting`         | Programmatically inject the content script when a WhatsApp Web tab was opened before the extension loaded (avoids “Receiving end does not exist”). |
| `host_permissions` for `https://web.whatsapp.com/*` | Inject the page bridge only on WhatsApp Web where features operate. |

## Data usage (privacy practices)

- **Does the extension handle user data?** Yes — locally, in the browser, to implement features on WhatsApp Web.
- **Is data transmitted to the developer’s servers?** Not by this extension build; there is no NovaFlow backend in this repository.
- **Privacy policy URL:** Host `docs/privacy-policy.html` (edited with your contact info) on **HTTPS** and paste the URL here.

## Listing copy reminders

- Do not imply official partnership with Meta or WhatsApp.
- Avoid positioning the product as a tool for spam or unsolicited bulk messaging.

## Technical package

- Upload a ZIP of the **built** extension: the contents of `NovaFlow/dist/` after `npm run build`.

## Pre-submission cleanup (repo hygiene)

- Do **not** ship dev dumps (e.g. saved `website-structure.html` from WhatsApp), personal JSON exports, or secrets in the ZIP.
- Re-run `npm run build` so `dist/` includes **minified** scripts and **no source maps** for the popup build.
- `@wppconnect/wa-js` is pinned in `package.json`; after WhatsApp Web updates, if features break, bump wa-js per [wa-js releases](https://github.com/wppconnect-team/wa-js/releases) and rebuild. Store ZIP must match the notices in `THIRD_PARTY_NOTICES.md`.
