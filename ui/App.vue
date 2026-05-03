<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { ParticipantExportRow } from "../src/participantRow";
import {
  BULK_DEMO_CSV,
  MAX_BULK_RECIPIENTS,
  normalizeToWid,
  parseBulkRecipientFile,
  type BulkRecipient,
} from "./bulkRecipientImport";
import {
  buildExport,
  downloadBlob,
  finalizeParticipantRows,
  mergeParticipantRowsDedup,
  renderExportPreview,
  type ExportFormat,
} from "./participantExport";

type TabId = "broadcast" | "audiences";

type WaLoginUi = "unknown" | "logged_in" | "qr_or_login";

const tab = ref<TabId>("broadcast");
const status = ref<string>("");
const error = ref<string>("");
const tabId = ref<number | undefined>();
const onWa = ref(false);
const loginUiState = ref<WaLoginUi>("unknown");

const wid = ref("");
const message = ref("");

const bulkFileInput = ref<HTMLInputElement | null>(null);
const bulkRecipients = ref<BulkRecipient[]>([]);
const bulkDelayMs = ref(1800);
const bulkSending = ref(false);
const stopBulkRequested = ref(false);
const bulkLastSummary = ref("");

const groups = ref<{ id: string; name: string }[]>([]);
const groupQuery = ref("");
const selectedGroupIds = ref<string[]>([]);
const comboOpen = ref(false);
const comboInputRef = ref<HTMLInputElement | null>(null);
const includeAdmins = ref(false);
const exportFormat = ref<ExportFormat>("csv");
const previewData = ref<ParticipantExportRow[]>([]);
const exportBusy = ref(false);
const lastExportCount = ref(0);
const lastGroupsFetchAt = ref(0);
/** True while Connect runs — avoids fetchGroupsList fighting the same status line / bridge. */
const connectBusy = ref(false);

async function probeWhatsAppLogin(): Promise<void> {
  loginUiState.value = "unknown";
  if (!tabId.value || !onWa.value) return;
  try {
    await ensureContentScriptAttached(tabId.value);
    const raw = (await chrome.tabs.sendMessage(tabId.value, {
      nova: "v1",
      cmd: "probeLogin",
    })) as { ok?: boolean; state?: WaLoginUi };
    if (raw?.ok && raw.state) loginUiState.value = raw.state;
  } catch {
    loginUiState.value = "unknown";
  }
}

async function detectTab(): Promise<void> {
  error.value = "";
  const r = (await chrome.runtime.sendMessage({
    nova: "v1",
    cmd: "getActiveWaTab",
  })) as { ok?: boolean; tabId?: number; url?: string };
  if (r?.ok && r.tabId) {
    tabId.value = r.tabId;
    onWa.value = true;
    status.value = "WhatsApp Web tab active.";
    await probeWhatsAppLogin();
    if (loginUiState.value === "qr_or_login") {
      status.value = "WhatsApp Web is open — please log in (scan the QR code in that tab) to continue.";
    }
  } else {
    tabId.value = undefined;
    onWa.value = false;
    loginUiState.value = "unknown";
    status.value = "Open web.whatsapp.com in this window, then open NovaFlow again.";
  }
}

async function assertWhatsAppLoggedIn(): Promise<void> {
  await probeWhatsAppLogin();
  if (loginUiState.value === "qr_or_login") {
    throw new Error("Please log in to WhatsApp Web — scan the QR code in the browser tab, then try again.");
  }
}

async function openWa(): Promise<void> {
  await chrome.runtime.sendMessage({ nova: "v1", cmd: "openWhatsApp" });
  status.value = "Opening WhatsApp Web…";
}

async function ensureContentScriptAttached(id: number): Promise<void> {
  const r = (await chrome.runtime.sendMessage({
    nova: "v1",
    cmd: "ensureContentScript",
    tabId: id,
  })) as { ok?: boolean; error?: string };
  if (!r?.ok) throw new Error(r?.error ?? "Could not attach to this tab. Refresh WhatsApp Web and try again.");
}

async function sendBridge<T>(payload: Record<string, unknown>): Promise<T> {
  if (!tabId.value) throw new Error("No WhatsApp Web tab.");
  await ensureContentScriptAttached(tabId.value);
  let raw: unknown;
  try {
    raw = await chrome.tabs.sendMessage(tabId.value, {
      nova: "v1",
      cmd: "bridge",
      payload,
    });
  } catch {
    await ensureContentScriptAttached(tabId.value);
    raw = await chrome.tabs.sendMessage(tabId.value, {
      nova: "v1",
      cmd: "bridge",
      payload,
    });
  }
  const r = raw as { ok?: boolean; res?: { ok: boolean; data?: T; error?: string }; error?: string };
  if (!r?.ok) throw new Error(r?.error ?? "Extension bridge failed");
  const inner = r.res;
  if (!inner?.ok) throw new Error(inner?.error ?? "Page bridge failed");
  return inner.data as T;
}

async function connect(): Promise<void> {
  error.value = "";
  try {
    await detectTab();
    if (!tabId.value) return;
    if (loginUiState.value === "qr_or_login") {
      status.value =
        "Please log in to WhatsApp Web — scan the QR code in the WhatsApp tab, then click Connect again.";
      return;
    }
    connectBusy.value = true;
    status.value = "Loading NovaFlow bridge…";
    await sendBridge({ type: "ping" });
    status.value = "Waiting for WhatsApp Web to be ready…";
    await sendBridge<{ ready: boolean }>({ type: "waitReady", timeoutMs: 75_000 });
    let authenticated = false;
    try {
      const ls = await sendBridge<{ authenticated: boolean }>({ type: "getLoginState" });
      authenticated = Boolean(ls?.authenticated);
    } catch {
      authenticated = loginUiState.value === "logged_in";
    }
    if (!authenticated) {
      loginUiState.value = "qr_or_login";
      status.value =
        "Please log in to WhatsApp Web — scan the QR code in the WhatsApp tab, then click Connect again.";
      return;
    }
    loginUiState.value = "logged_in";
    status.value = "Connected to WhatsApp Web.";
    void fetchGroupsList(false);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    status.value = "";
  } finally {
    connectBusy.value = false;
  }
}

async function sendMessageNow(): Promise<void> {
  error.value = "";
  try {
    if (!wid.value.trim() || !message.value.trim()) {
      error.value = "Enter a chat id and a message.";
      return;
    }
    await assertWhatsAppLoggedIn();
    const rawWid = wid.value.trim();
    const chatWid = normalizeToWid(rawWid) ?? rawWid;
    await sendBridge({ type: "waitReady", timeoutMs: 75_000 });
    await sendBridge({ type: "sendText", wid: chatWid, text: message.value });
    status.value = "Message sent.";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function downloadBulkDemo(): void {
  downloadBlob(
    new Blob([BULK_DEMO_CSV], { type: "text/csv;charset=utf-8" }),
    "NovaFlow_bulk_recipients_demo.csv",
  );
  status.value = "Demo CSV downloaded — one chat per line (number or wa_id). Add yours, save, then Choose file.";
}

function pickBulkFile(): void {
  bulkFileInput.value?.click();
}

async function onBulkFile(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  error.value = "";
  bulkLastSummary.value = "";
  if (!file) return;
  try {
    const parsed = await parseBulkRecipientFile(file);
    if (parsed.length === 0) {
      error.value = "No valid recipients found. Use wa_id / id / phone columns or one id per line.";
      bulkRecipients.value = [];
      return;
    }
    const capped = parsed.slice(0, MAX_BULK_RECIPIENTS);
    bulkRecipients.value = capped;
    const extra = parsed.length > MAX_BULK_RECIPIENTS ? ` (list truncated to ${MAX_BULK_RECIPIENTS}.)` : "";
    status.value = `Loaded ${capped.length} unique chat id(s) from ${file.name}.${extra}`;
    if (parsed.length > MAX_BULK_RECIPIENTS) {
      error.value = `Only the first ${MAX_BULK_RECIPIENTS} recipients are loaded. Split the file to send more.`;
    }
  } catch (e) {
    bulkRecipients.value = [];
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function sendBulkToFile(): Promise<void> {
  error.value = "";
  bulkLastSummary.value = "";
  if (!message.value.trim()) {
    error.value = "Enter the message to send.";
    return;
  }
  if (bulkRecipients.value.length === 0) {
    error.value = "Choose a file with recipients first.";
    return;
  }
  if (bulkSending.value) return;
  try {
    await assertWhatsAppLoggedIn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return;
  }

  bulkSending.value = true;
  stopBulkRequested.value = false;
  let ok = 0;
  let failed = 0;
  const text = message.value;
  const delay = Math.max(400, Math.min(60_000, bulkDelayMs.value || 1800));

  try {
    await sendBridge({ type: "waitReady", timeoutMs: 75_000 });
    const total = bulkRecipients.value.length;
    for (let i = 0; i < total; i++) {
      if (stopBulkRequested.value) {
        status.value = `Stopped after ${i} attempt(s). Sent: ${ok}, failed: ${failed}.`;
        break;
      }
      const { wid: chatWid } = bulkRecipients.value[i]!;
      status.value = `Sending ${i + 1} / ${total} (${chatWid})…`;
      try {
        await sendBridge({ type: "sendText", wid: chatWid, text });
        ok++;
      } catch {
        failed++;
      }
      if (i < total - 1 && !stopBulkRequested.value) {
        await sleep(delay);
      }
    }
    if (!stopBulkRequested.value || ok + failed === total) {
      status.value = `Bulk finished. Sent: ${ok}, failed: ${failed}.`;
    }
    bulkLastSummary.value = `OK ${ok} · Failed ${failed}`;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    bulkSending.value = false;
    stopBulkRequested.value = false;
  }
}

function requestStopBulk(): void {
  stopBulkRequested.value = true;
}

/** Load group list from WhatsApp (used automatically + “Refresh”). */
async function fetchGroupsList(force: boolean): Promise<void> {
  if (!tabId.value || !onWa.value) return;
  if (loginUiState.value === "qr_or_login") return;
  if (connectBusy.value && !force) return;
  const freshEnough =
    !force && groups.value.length > 0 && Date.now() - lastGroupsFetchAt.value < 60_000;
  if (freshEnough) return;
  error.value = "";
  try {
    status.value = "Waiting for WhatsApp Web to be ready…";
    await sendBridge({ type: "waitReady", timeoutMs: 75_000 });
    if (connectBusy.value && !force) return;
    status.value = "Loading groups from WhatsApp…";
    const data = await sendBridge<{ groups: { id: string; name: string }[] }>({ type: "listGroups" });
    if (connectBusy.value && !force) return;
    groups.value = data.groups ?? [];
    lastGroupsFetchAt.value = Date.now();
    status.value = `Loaded ${groups.value.length} group(s). Search below to add them to the export.`;
  } catch (e) {
    groups.value = [];
    error.value = e instanceof Error ? e.message : String(e);
    status.value = "Could not load groups — click Connect, then Refresh groups.";
  }
}

async function refreshGroups(): Promise<void> {
  previewData.value = [];
  await fetchGroupsList(true);
}

function groupLabel(id: string): string {
  return groups.value.find((g) => g.id === id)?.name || id;
}

const availableForPick = computed(() => {
  const q = groupQuery.value.trim().toLowerCase();
  const sel = new Set(selectedGroupIds.value);
  return groups.value
    .filter((g) => {
      if (sel.has(g.id)) return false;
      if (!q) return true;
      return (g.name || "").toLowerCase().includes(q) || g.id.toLowerCase().includes(q);
    })
    .slice(0, 60);
});

const previewBoxText = computed(() => renderExportPreview(previewData.value, exportFormat.value));

const exportLabelForFilename = computed(() => {
  const names = selectedGroupIds.value.map((id) => groupLabel(id));
  const s = names.join("_").replace(/[^a-zA-Z0-9\-_]+/g, "_").replace(/_+/g, "_");
  return (s || "groups").slice(0, 72);
});

function addGroupChip(id: string): void {
  if (selectedGroupIds.value.includes(id)) return;
  selectedGroupIds.value = [...selectedGroupIds.value, id];
  groupQuery.value = "";
  comboOpen.value = true;
  comboInputRef.value?.focus();
}

function removeGroupChip(id: string): void {
  selectedGroupIds.value = selectedGroupIds.value.filter((x) => x !== id);
  previewData.value = [];
}

function onComboBackspace(e: KeyboardEvent): void {
  if (groupQuery.value.length > 0) return;
  e.preventDefault();
  const s = selectedGroupIds.value;
  if (s.length === 0) return;
  selectedGroupIds.value = s.slice(0, -1);
  previewData.value = [];
}

let comboCloseTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleCloseCombo(): void {
  window.clearTimeout(comboCloseTimer);
  comboCloseTimer = window.setTimeout(() => {
    comboOpen.value = false;
  }, 200);
}
function cancelCloseCombo(): void {
  window.clearTimeout(comboCloseTimer);
}

watch(groups, (list) => {
  const ids = new Set(list.map((g) => g.id));
  selectedGroupIds.value = selectedGroupIds.value.filter((id) => ids.has(id));
});

const bulkPreviewLine = computed(() => {
  const list = bulkRecipients.value;
  if (!list.length) return "";
  const head = list
    .slice(0, 5)
    .map((r) => r.wid)
    .join(", ");
  return list.length > 5 ? `${head}, …` : head;
});

async function previewExport(): Promise<void> {
  error.value = "";
  if (selectedGroupIds.value.length === 0) {
    error.value = "Add at least one group from the search box.";
    return;
  }
  exportBusy.value = true;
  previewData.value = [];
  try {
    await assertWhatsAppLoggedIn();
    await sendBridge({ type: "waitReady", timeoutMs: 75_000 });
    const merged: ParticipantExportRow[] = [];
    for (const gid of selectedGroupIds.value) {
      const data = await sendBridge<{ participants: ParticipantExportRow[] }>({
        type: "getParticipants",
        groupId: gid,
        includeAdmins: includeAdmins.value,
      });
      const gname = groupLabel(gid);
      for (const r of data.participants ?? []) {
        merged.push({
          ...r,
          source_group_id: gid,
          source_group_name: gname,
        });
      }
      await sleep(280);
    }
    previewData.value = finalizeParticipantRows(mergeParticipantRowsDedup(merged));
    lastExportCount.value = previewData.value.length;
    status.value = `Preview ready: ${previewData.value.length} unique contact(s). Choose export type, then Download.`;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    exportBusy.value = false;
  }
}

function downloadExport(): void {
  error.value = "";
  if (previewData.value.length === 0) {
    error.value = "Click Preview first to load contacts.";
    return;
  }
  const built = buildExport(previewData.value, exportFormat.value, exportLabelForFilename.value);
  downloadBlob(built.blob, built.filename);
  status.value = `Downloaded ${built.filename} (${previewData.value.length} rows).`;
}

async function copyExportText(): Promise<void> {
  const t = previewBoxText.value;
  if (!t.trim()) {
    error.value = "Nothing to copy — run Preview first.";
    return;
  }
  error.value = "";
  await navigator.clipboard.writeText(t);
  status.value = "Preview contents copied to clipboard.";
}

/** Same asset as manifest `icons` — works inside chrome-extension:// popup. */
const logoUrl = chrome.runtime.getURL("icons/icon.png");

/** Full NovaFlow UI only after WhatsApp Web reports a logged-in session. */
const showNovaFlowApp = computed(() => onWa.value && loginUiState.value === "logged_in");

const gateTitle = computed(() =>
  onWa.value ? "Log in to WhatsApp Web first" : "Open WhatsApp Web first",
);

async function recheckAfterLogin(): Promise<void> {
  error.value = "";
  status.value = "";
  await detectTab();
  if (onWa.value && loginUiState.value === "logged_in") {
    void fetchGroupsList(false);
  }
}

async function onWindowFocusProbe(): Promise<void> {
  if (!onWa.value || !tabId.value) return;
  const wasQr = loginUiState.value === "qr_or_login";
  await probeWhatsAppLogin();
  if (loginUiState.value === "logged_in" && wasQr) {
    void fetchGroupsList(false);
  }
  if (loginUiState.value === "logged_in" && groups.value.length === 0) {
    void fetchGroupsList(false);
  }
}

watch(includeAdmins, () => {
  previewData.value = [];
});

watch(
  selectedGroupIds,
  () => {
    previewData.value = [];
  },
  { deep: true },
);

watch(
  () => tab.value,
  (t) => {
    if (t === "audiences" && onWa.value && tabId.value && loginUiState.value === "logged_in") {
      void fetchGroupsList(false);
    }
  },
);

onMounted(async () => {
  await detectTab();
  if (onWa.value && tabId.value && loginUiState.value === "logged_in") {
    void fetchGroupsList(false);
  }
  window.addEventListener("focus", onWindowFocusProbe);
});

onUnmounted(() => {
  window.removeEventListener("focus", onWindowFocusProbe);
});
</script>

<template>
  <div class="shell">
    <header class="hero">
      <img class="logo-img" :src="logoUrl" width="48" height="48" alt="NovaFlow" />
      <div class="hero-text">
        <h1>NovaFlow</h1>
        <p class="tagline">The dual-power tool for WhatsApp marketing</p>
      </div>
    </header>

    <template v-if="!showNovaFlowApp">
      <section class="gate-panel">
        <h2 class="gate-title">{{ gateTitle }}</h2>
        <ol class="gate-steps">
          <li>Check if you are logged in. If not, log in and refresh the page before opening the popup.</li>
          <li>Please turn off other extensions that work on WhatsApp.</li>
          <li>
            Refresh the
            <a href="https://web.whatsapp.com/" target="_blank" rel="noopener noreferrer">web.whatsapp.com</a>
            page and open the extension popup.
          </li>
        </ol>
        <p class="gate-contact">
          If this still does not work, please contact at
          <a href="mailto:maramsaiharshavardhanreddy@gmail.com">maramsaiharshavardhanreddy@gmail.com</a>.
        </p>
        <div class="row gate-actions">
          <button v-if="!onWa" type="button" class="btn secondary" @click="openWa">Open WhatsApp Web</button>
          <button type="button" class="btn primary" @click="recheckAfterLogin">
            {{ onWa ? "I've logged in — check again" : "Check again" }}
          </button>
        </div>
      </section>
    </template>

    <template v-else>
    <p class="disclaimer">
      Independent extension — not affiliated with Meta or WhatsApp. Use only with contacts who have agreed to hear
      from you.
    </p>

    <nav class="tabs" role="tablist">
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'broadcast'"
        :class="{ active: tab === 'broadcast' }"
        @click="tab = 'broadcast'"
      >
        Broadcast
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="tab === 'audiences'"
        :class="{ active: tab === 'audiences' }"
        @click="tab = 'audiences'"
      >
        Audiences
      </button>
    </nav>

    <section class="panel">
      <div class="row">
        <button type="button" class="btn secondary" @click="openWa">Open WhatsApp Web</button>
        <button type="button" class="btn primary" @click="connect">Connect</button>
      </div>
      <p v-if="status" class="status">{{ status }}</p>
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <p v-if="!onWa" class="hint">Tip: focus a WhatsApp Web tab, then click Connect.</p>
    </section>

    <section v-show="tab === 'broadcast'" class="panel fade">
      <h2>Broadcast</h2>
      <p class="muted">
        Send the <strong>same</strong> text to one chat, or load a file of many recipients. Supported ids:
        <code>…@lid</code> (linked id), <code>…@c.us</code> / mobile digits with country code, or <code>…@g.us</code> for
        groups. Export from Audiences works as-is (use <code>wa_id</code> or <code>phone_number</code> column).
      </p>

      <label class="field">
        <span>Message (used for single send and bulk)</span>
        <textarea v-model="message" rows="5" placeholder="Write your message…" />
      </label>

      <h3 class="subhead">One recipient</h3>
      <label class="field">
        <span>Chat id (WID)</span>
        <input
          v-model="wid"
          type="text"
          autocomplete="off"
          placeholder="e.g. 5511999999999@c.us or 54619166269638@lid"
        />
      </label>
      <button type="button" class="btn primary wide" :disabled="!onWa || bulkSending" @click="sendMessageNow">
        Send message
      </button>

      <h3 class="subhead">Bulk from file</h3>
      <p class="muted small">
        Put your message in the box above, then pick a file. Each row is one recipient: either digits only (with
        country code, e.g. <code>919059362699</code>) or a full id (e.g. <code>…@lid</code>, <code>…@c.us</code>). CSV /
        Excel / JSON / .txt supported; extra columns from Audiences export still work.
      </p>
      <div class="row bulk-actions">
        <button type="button" class="btn secondary" @click="downloadBulkDemo">Download demo CSV</button>
        <button type="button" class="btn secondary" :disabled="bulkSending" @click="pickBulkFile">
          Choose file…
        </button>
        <input
          ref="bulkFileInput"
          class="sr-only"
          type="file"
          accept=".csv,.txt,.json,.xlsx,.xls"
          @change="onBulkFile"
        />
      </div>
      <p v-if="bulkRecipients.length" class="muted small">
        Ready: <strong>{{ bulkRecipients.length }}</strong> unique chat(s). Preview: {{ bulkPreviewLine }}
      </p>
      <label class="field">
        <span>Delay between sends (ms)</span>
        <input
          v-model.number="bulkDelayMs"
          type="number"
          min="400"
          max="60000"
          step="100"
          :disabled="bulkSending"
        />
      </label>
      <div class="row bulk-actions">
        <button type="button" class="btn primary" :disabled="!onWa || bulkSending || bulkRecipients.length === 0" @click="sendBulkToFile">
          Send to all in file
        </button>
        <button type="button" class="btn secondary" :disabled="!bulkSending" @click="requestStopBulk">Stop</button>
      </div>
      <p v-if="bulkLastSummary" class="muted small">{{ bulkLastSummary }}</p>
    </section>

    <section v-show="tab === 'audiences'" class="panel fade">
      <h2>Audiences</h2>
      <p class="muted">
        Groups load automatically when WhatsApp Web is open (and again after Connect). Search in the box below — a
        dropdown appears; click groups to add them as chips. Remove with × or backspace when the search is empty.
        Preview loads contacts; Download saves the file in the format you pick.
      </p>
      <div class="row bulk-actions">
        <button type="button" class="btn secondary" :disabled="!onWa || exportBusy" @click="refreshGroups">
          Refresh groups
        </button>
        <span v-if="groups.length" class="muted small">{{ groups.length }} group(s) in account</span>
      </div>

      <label class="field">
        <span>Groups (search + multi-select)</span>
        <div class="group-combo-wrap">
          <div
            class="group-combo"
            role="combobox"
            :aria-expanded="comboOpen"
            @mousedown="cancelCloseCombo"
          >
            <div class="group-combo-inner">
              <span v-for="gid in selectedGroupIds" :key="gid" class="chip" :title="gid">
                <span class="chip-label">{{ groupLabel(gid) }}</span>
                <button type="button" class="chip-x" title="Remove" @click.stop="removeGroupChip(gid)">×</button>
              </span>
              <input
                ref="comboInputRef"
                v-model="groupQuery"
                type="text"
                class="group-combo-input"
                autocomplete="off"
                placeholder="Type to search…"
                :disabled="!onWa"
                @focus="comboOpen = true"
                @input="comboOpen = true"
                @keydown.backspace="onComboBackspace"
                @blur="scheduleCloseCombo"
              />
            </div>
          </div>
          <ul
            v-show="comboOpen && availableForPick.length > 0"
            class="group-dd"
            role="listbox"
            @mousedown.prevent
          >
            <li
              v-for="g in availableForPick"
              :key="g.id"
              role="option"
              class="group-dd-item"
              @mousedown.prevent="addGroupChip(g.id)"
            >
              {{ g.name || g.id }}
            </li>
          </ul>
        </div>
      </label>
      <p v-if="onWa && groups.length === 0 && !exportBusy" class="hint">Waiting for groups… open WhatsApp Web fully, or click Refresh groups.</p>
      <p v-if="onWa && groups.length && !availableForPick.length && groupQuery.trim()" class="hint">
        No more matches — clear search or remove a chip to see others.
      </p>

      <h3 class="subhead">Export contacts from groups</h3>
      <label class="check">
        <input v-model="includeAdmins" type="checkbox" />
        <span>Include admins (off by default — admins are excluded)</span>
      </label>
      <label class="field">
        <span>Export file type</span>
        <select v-model="exportFormat" :disabled="exportBusy">
          <option value="csv">CSV</option>
          <option value="json">JSON</option>
          <option value="vcf">vCard (.vcf)</option>
          <option value="xlsx">Excel (.xlsx)</option>
          <option value="pdf">PDF (table)</option>
        </select>
      </label>
      <div class="row bulk-actions">
        <button type="button" class="btn primary" :disabled="!onWa || exportBusy" @click="previewExport">
          Preview
        </button>
        <button
          type="button"
          class="btn secondary"
          :disabled="!onWa || exportBusy || previewData.length === 0"
          @click="downloadExport"
        >
          Download
        </button>
        <button type="button" class="btn secondary" :disabled="!previewBoxText.trim()" @click="copyExportText">
          Copy preview
        </button>
      </div>
      <p v-if="lastExportCount" class="muted small">Preview rows: {{ lastExportCount }} (unique by wa_id).</p>
      <textarea :value="previewBoxText" class="csv-preview" readonly rows="12" placeholder="Preview appears here after you click Preview…" />
    </section>
    </template>
  </div>
</template>

<style scoped>
.shell {
  padding: 16px 18px 22px;
}

.hero {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 10px;
}

.logo-img {
  width: 48px;
  height: 48px;
  border-radius: 14px;
  object-fit: cover;
  flex-shrink: 0;
  box-shadow: 0 0 20px rgba(56, 189, 248, 0.35);
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.9);
}

.hero-text h1 {
  margin: 0;
  font-size: 1.45rem;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.tagline {
  margin: 4px 0 0;
  font-size: 0.78rem;
  color: var(--nf-muted);
  line-height: 1.35;
  max-width: 28rem;
}

.disclaimer {
  font-size: 0.72rem;
  color: var(--nf-muted);
  line-height: 1.45;
  margin: 0 0 14px;
  padding: 10px 12px;
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: var(--nf-radius);
}

.gate-panel {
  background: rgba(30, 41, 59, 0.95);
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: var(--nf-radius);
  padding: 16px 18px 20px;
  margin-bottom: 12px;
}

.gate-title {
  margin: 0 0 12px;
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--nf-text);
}

.gate-steps {
  margin: 0 0 14px;
  padding-left: 1.25rem;
  font-size: 0.82rem;
  color: var(--nf-muted);
  line-height: 1.55;
}

.gate-steps li {
  margin-bottom: 8px;
}

.gate-steps a {
  color: var(--nf-accent);
}

.gate-contact {
  margin: 0 0 16px;
  font-size: 0.8rem;
  color: var(--nf-muted);
  line-height: 1.5;
}

.gate-contact a {
  color: var(--nf-accent);
  word-break: break-all;
}

.gate-actions {
  margin-top: 4px;
}

.tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.tabs button {
  flex: 1;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(30, 41, 59, 0.85);
  color: var(--nf-muted);
  font-weight: 600;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}

.tabs button.active {
  color: var(--nf-text);
  border-color: rgba(56, 189, 248, 0.55);
  background: linear-gradient(135deg, rgba(56, 189, 248, 0.2), rgba(167, 139, 250, 0.18));
}

.panel {
  background: rgba(30, 41, 59, 0.92);
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: var(--nf-radius);
  padding: 14px;
  margin-bottom: 12px;
}

.panel h2 {
  margin: 0 0 8px;
  font-size: 1.05rem;
}

.fade {
  animation: fadein 0.2s ease;
}

@keyframes fadein {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.btn {
  border: none;
  border-radius: 10px;
  padding: 9px 14px;
  font-weight: 600;
  font-size: 0.85rem;
}

.btn.primary {
  background: linear-gradient(135deg, #0ea5e9, #8b5cf6);
  color: #fff;
}

.btn.primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn.secondary {
  background: rgba(51, 65, 85, 0.95);
  color: var(--nf-text);
  border: 1px solid rgba(148, 163, 184, 0.35);
}

.btn.wide {
  width: 100%;
  margin-top: 8px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
  font-size: 0.8rem;
  color: var(--nf-muted);
}

.field input,
.field textarea,
.field select {
  width: 100%;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.65);
  color: var(--nf-text);
}

.field textarea {
  resize: vertical;
  min-height: 100px;
}

.muted {
  font-size: 0.78rem;
  color: var(--nf-muted);
  margin: 0 0 8px;
  line-height: 1.45;
}

.muted code {
  font-size: 0.72rem;
  color: var(--nf-accent);
}

.status {
  margin: 10px 0 0;
  font-size: 0.8rem;
  color: var(--nf-success);
}

.err {
  margin: 10px 0 0;
  font-size: 0.8rem;
  color: var(--nf-danger);
}

.hint {
  margin: 8px 0 0;
  font-size: 0.75rem;
  color: var(--nf-muted);
}

.csv-preview {
  margin-top: 10px;
  width: 100%;
  font-size: 0.72rem;
  font-family: ui-monospace, monospace;
}

.subhead {
  margin: 14px 0 8px;
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--nf-text);
}

.check {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: 10px;
  font-size: 0.8rem;
  color: var(--nf-muted);
  line-height: 1.4;
}

.check input {
  margin-top: 3px;
  flex-shrink: 0;
}

.small {
  font-size: 0.72rem;
  margin-top: 6px;
}

.bulk-actions {
  margin-top: 8px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.group-combo-wrap {
  position: relative;
  margin-top: 4px;
}

.group-combo {
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.65);
  min-height: 44px;
}

.group-combo-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 4px 6px 4px 8px;
  border-radius: 8px;
  background: rgba(56, 189, 248, 0.18);
  border: 1px solid rgba(56, 189, 248, 0.45);
  font-size: 0.78rem;
  color: var(--nf-text);
}

.chip:hover {
  background: rgba(56, 189, 248, 0.28);
}

.chip-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 11rem;
}

.chip-x {
  border: none;
  background: transparent;
  color: var(--nf-muted);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
  padding: 0 2px;
  border-radius: 4px;
}

.chip-x:hover {
  color: #fecaca;
  background: rgba(239, 68, 68, 0.25);
}

.group-combo-input {
  flex: 1;
  min-width: 8rem;
  border: none;
  outline: none;
  background: transparent;
  color: var(--nf-text);
  font-size: 0.85rem;
  padding: 6px 4px;
}

.group-dd {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 20;
  margin: 4px 0 0;
  padding: 4px 0;
  max-height: 200px;
  overflow-y: auto;
  list-style: none;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.98);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}

.group-dd-item {
  padding: 8px 12px;
  font-size: 0.82rem;
  cursor: pointer;
  color: var(--nf-text);
}

.group-dd-item:hover {
  background: rgba(56, 189, 248, 0.15);
}
</style>
