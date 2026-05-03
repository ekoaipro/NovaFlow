import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");

const manifest = {
  manifest_version: 3,
  name: "__MSG_appName__",
  short_name: "__MSG_appShort__",
  description: "__MSG_appDesc__",
  version: "1.0.0",
  default_locale: "en",
  action: {
    default_title: "NovaFlow",
    default_popup: "index.html",
    default_icon: { 16: "icons/icon.png", 48: "icons/icon.png", 128: "icons/icon.png" },
  },
  icons: { 16: "icons/icon.png", 48: "icons/icon.png", 128: "icons/icon.png" },
  background: { service_worker: "background.js", type: "module" },
  permissions: ["storage", "activeTab", "clipboardWrite", "scripting"],
  host_permissions: ["https://web.whatsapp.com/*"],
  content_scripts: [
    {
      matches: ["https://web.whatsapp.com/*"],
      js: ["content-script.js"],
      run_at: "document_idle",
    },
  ],
  web_accessible_resources: [
    {
      resources: ["injected.js"],
      matches: ["https://web.whatsapp.com/*"],
    },
  ],
};

fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
