/**
 * NovaFlow page-world bridge. Loads @wppconnect/wa-js (Apache-2.0).
 *
 * wa-js is published as a Webpack bundle that assigns the real API to
 * `self.WPP`. Esbuild also emits `require("@wppconnect/wa-js")` shims for
 * normal imports — those do NOT carry `loader`; using them caused
 * `undefined.onFullReady`. Always read APIs from `globalThis.WPP` / `self.WPP`.
 *
 * If the browser console shows "func is not an exported function" from injected.js,
 * WhatsApp Web’s internals drifted from this @wppconnect/wa-js build — bump the
 * dependency (see package.json) or watch https://github.com/wppconnect-team/wa-js/releases.
 */
// Snapshot the *native* console BEFORE anything else (wa-js's import or WA Web rewires
// could clobber it). The relay below also forwards every log to the content script,
// which logs from the isolated world where `console` isn't hijacked.
const nativeConsole = ((): { log: (...a: unknown[]) => void; error: (...a: unknown[]) => void } => {
  try {
    return { log: console.log.bind(console), error: console.error.bind(console) };
  } catch {
    return { log: () => undefined, error: () => undefined };
  }
})();

import { LOG_MSG_NS, PAGE_MSG_NS } from "../src/protocol";
import type { LogEnvelope } from "../src/protocol";

const LOG = "[NovaFlow:inject]";
const safeStringify = (v: unknown): unknown => {
  if (v == null) return v;
  const t = typeof v;
  if (t === "string" || t === "number" || t === "boolean") return v;
  if (v instanceof Error) return { __error: true, message: v.message, stack: v.stack };
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    try {
      return String(v);
    } catch {
      return "[unserializable]";
    }
  }
};
const relayLog = (level: "log" | "error", args: unknown[]): void => {
  try {
    const env: LogEnvelope = { ns: LOG_MSG_NS, level, args: args.map(safeStringify) };
    window.postMessage(env, "*");
  } catch {
    /* relay best-effort */
  }
};
const dbg = (...args: unknown[]): void => {
  try {
    nativeConsole.log(LOG, ...args);
  } catch {
    /* noop */
  }
  relayLog("log", [LOG, ...args]);
};
const dbgErr = (...args: unknown[]): void => {
  try {
    nativeConsole.error(LOG, ...args);
  } catch {
    /* noop */
  }
  relayLog("error", [LOG, ...args]);
};

dbg("page-bridge IIFE running, location=", location.href);

// Importing wa-js synchronously evaluates its webpack bootstrap. If THAT throws
// silently, no later log fires — wrap so we surface the crash via the relay.
declare const require: (name: string) => unknown;
try {
  require("@wppconnect/wa-js");
  dbg("wa-js import completed, WPP present=", typeof (globalThis as { WPP?: unknown }).WPP);
} catch (e) {
  dbgErr("wa-js import THREW:", e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e));
}

import type { ParticipantExportRow } from "../src/participantRow";
import type { BridgeEnvelope, PageRequest, PageResponse } from "../src/protocol";

type WppApi = typeof import("@wppconnect/wa-js");

function readWpp(): WppApi | undefined {
  const root = globalThis as typeof globalThis & { WPP?: WppApi; self?: typeof globalThis & { WPP?: WppApi } };
  return root.WPP ?? root.self?.WPP;
}

function getWpp(): WppApi {
  const wpp = readWpp();
  if (!wpp) {
    throw new Error(
      "NovaFlow: wa-js did not expose global WPP (wa-js may be incompatible with this WhatsApp Web build).",
    );
  }
  return wpp;
}

/** Wait briefly for wa-js to attach `globalThis.WPP` after the IIFE finishes. */
async function awaitWpp(maxMs: number): Promise<WppApi> {
  const start = Date.now();
  let wpp = readWpp();
  if (!wpp) dbg("awaitWpp: WPP not yet on globalThis, polling up to", maxMs, "ms");
  while (!wpp && Date.now() - start < maxMs) {
    await new Promise((r) => setTimeout(r, 80));
    wpp = readWpp();
  }
  if (!wpp) {
    dbgErr("awaitWpp: gave up after", Date.now() - start, "ms — WPP never attached");
    return getWpp();
  }
  dbg("awaitWpp: WPP found after", Date.now() - start, "ms, version=", (wpp as { version?: unknown }).version);
  return wpp;
}

function reply(id: string, res: PageResponse<unknown>): void {
  const payload: BridgeEnvelope = { ns: PAGE_MSG_NS, id, res };
  window.postMessage(payload, "*");
}

function serializeWid(id: unknown): string {
  if (id == null) return "";
  if (typeof id === "string") return id;
  if (typeof id === "object" && id !== null && "_serialized" in id) {
    return String((id as { _serialized: string })._serialized);
  }
  if (typeof id === "object" && id !== null && "toString" in id && typeof (id as { toString(): unknown }).toString === "function") {
    return String((id as { toString(): string }).toString());
  }
  return String(id);
}

function widUserDigits(serialized: string): string {
  const m = /^(\d+)@(?:c\.us|s\.whatsapp\.net)$/i.exec(serialized);
  return m ? m[1] : "";
}

function pickStr(...vals: unknown[]): string {
  for (const v of vals) {
    const s = typeof v === "string" ? v.trim() : v != null ? String(v).trim() : "";
    if (s) return s;
  }
  return "";
}

function readLabels(c: Record<string, unknown>): string[] {
  const raw = c.labels;
  if (raw == null) return [];
  if (Array.isArray(raw)) return raw.map((x) => String(x)).filter(Boolean);
  if (typeof raw === "object") {
    const models = (raw as { models?: unknown[] }).models;
    if (Array.isArray(models)) {
      return models.map((x) => String(x)).filter(Boolean);
    }
    if (typeof (raw as { forEach?: unknown }).forEach === "function") {
      try {
        const out: string[] = [];
        (raw as { forEach: (fn: (item: unknown) => void) => void }).forEach((item: unknown) => {
          if (item != null) out.push(String(item));
        });
        return out.filter(Boolean);
      } catch {
        /* fall through */
      }
    }
    try {
      return Object.values(raw as Record<string, unknown>)
        .map((x) => (x != null ? String(x) : ""))
        .filter(Boolean);
    } catch {
      return [];
    }
  }
  return [];
}

async function enrichParticipant(wpp: WppApi, p: { id: unknown; isAdmin?: boolean; isSuperAdmin?: boolean }): Promise<ParticipantExportRow> {
  const wa_id = serializeWid(p.id);
  const is_admin = Boolean(p.isAdmin || p.isSuperAdmin);

  let phone_number = "";
  let saved_name = "";
  let public_name = "";
  let is_my_contact = false;
  let is_business = false;
  let labels: string[] = [];

  if (wa_id.includes("@c.us") || wa_id.includes("@s.whatsapp.net")) {
    phone_number = widUserDigits(wa_id.replace(/@s\.whatsapp\.net$/i, "@c.us"));
  }

  try {
    const c = await wpp.contact.get(wa_id);
    if (c) {
      const r = c as unknown as Record<string, unknown>;
      saved_name = pickStr(r.name, r.shortName);
      public_name = pickStr(r.pushname, r.verifiedName);
      is_business = Boolean(r.isBusiness);
      is_my_contact = Boolean(r.isMyContact);
      labels = readLabels(r);
    }
  } catch {
    /* contact may be unavailable for some ids */
  }

  if (wa_id.includes("@lid")) {
    try {
      const e = await wpp.contact.getPnLidEntry(wa_id);
      const pn = e.phoneNumber;
      const ser = typeof pn === "string" ? pn : pn && typeof pn === "object" && "_serialized" in pn ? String((pn as { _serialized: string })._serialized) : "";
      if (ser && (ser.includes("@c.us") || ser.includes("@s.whatsapp.net"))) {
        phone_number = widUserDigits(ser.replace(/@s\.whatsapp\.net$/i, "@c.us"));
      }
      if (e.contact) {
        if (!public_name) public_name = pickStr(e.contact.pushname, e.contact.verifiedName);
        if (!saved_name) saved_name = pickStr(e.contact.name, e.contact.shortName);
        if (e.contact.isBusiness != null) is_business = Boolean(e.contact.isBusiness);
      }
    } catch {
      /* mapping not available */
    }
  }

  return {
    wa_id,
    phone_number,
    formatted_phone: "",
    country_code: "",
    country_name: "",
    saved_name,
    public_name,
    is_my_contact,
    is_business,
    is_admin,
    labels: Array.isArray(labels) ? labels : [],
  };
}

const ENRICH_CONCURRENCY = 6;

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  }
  const n = Math.min(limit, Math.max(1, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

type GroupRow = { id: string; name: string };

function mapChatOrGroupToRow(g: { id?: unknown; name?: string; formattedTitle?: string }): GroupRow {
  const id = g.id?.toString?.() ?? String(g.id ?? "");
  const name = pickStr((g as { formattedTitle?: string }).formattedTitle, (g as { name?: string }).name);
  return { id, name };
}

function dedupeGroupRows(rows: GroupRow[]): GroupRow[] {
  const seen = new Set<string>();
  const out: GroupRow[] = [];
  for (const r of rows) {
    if (!r.id || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return await Promise.race([
    p,
    new Promise<never>((_, rej) => {
      setTimeout(() => {
        rej(new Error(`${label} timed out after ${ms}ms`));
      }, ms);
    }),
  ]);
}

const LIST_GROUPS_TIMEOUT_MS = 30_000;

async function listGroupRows(wpp: WppApi): Promise<GroupRow[]> {
  let rows: GroupRow[] = [];
  try {
    const groups = await withTimeout(wpp.group.getAllGroups(), LIST_GROUPS_TIMEOUT_MS, "WPP.group.getAllGroups");
    rows = (groups ?? [])
      .filter(Boolean)
      .map((g) => mapChatOrGroupToRow(g!));
  } catch {
    rows = [];
  }
  if (rows.length === 0) {
    try {
      const chats = await withTimeout(
        wpp.chat.list({ options: { onlyGroups: true, count: 500 } }),
        LIST_GROUPS_TIMEOUT_MS,
        "WPP.chat.list(onlyGroups)",
      );
      rows = (chats ?? [])
        .filter(Boolean)
        .map((c) => mapChatOrGroupToRow(c as { id?: unknown; name?: string; formattedTitle?: string }));
    } catch {
      /* fallback failed or timed out */
    }
  }
  return dedupeGroupRows(rows);
}

/** True when wa-js thinks the logged-in UI is usable (prefer these over `isAuthenticated` alone). */
function waConnSessionActive(wpp: WppApi): boolean {
  try {
    const c = wpp.conn as {
      isMainReady?: () => boolean;
      isMainLoaded?: () => boolean;
      isAuthenticated?: () => boolean;
    };
    if (typeof c.isMainReady === "function" && Boolean(c.isMainReady())) return true;
    if (typeof c.isMainLoaded === "function" && Boolean(c.isMainLoaded())) return true;
    if (typeof c.isAuthenticated === "function" && Boolean(c.isAuthenticated())) return true;
    return false;
  } catch {
    return false;
  }
}

function waDomShowsInbox(): boolean {
  // Newer WA Web builds dropped the legacy `data-testid` chatlist hooks. Fall through
  // to aria-labels (which WA keeps stable across class-name churn) and the structural
  // `#pane-side` / `.app-wrapper-web > .two` shell that always renders post-login.
  if (document.querySelector('[data-testid="chatlist-header"]')) return true;
  if (document.querySelector('[data-testid="chat-list-search"]')) return true;
  if (document.querySelector('[data-testid="chatlist"]')) return true;
  if (document.querySelector('[data-testid="conversation-panel-wrapper"]')) return true;
  if (document.querySelector('[aria-label="Chat list"]')) return true;
  if (document.querySelector('[aria-label="Chats"]')) return true;
  if (document.querySelector('[aria-label="Search input textbox"]')) return true;
  if (document.querySelector("#pane-side")) return true;
  if (document.querySelector("#side")) return true;
  if (document.querySelector("#app .two")) return true;
  // The QR / pairing screen shows the WA logo + the `landing-*` shell. If the shell
  // is gone and the app wrapper has rendered something else, treat as inbox.
  const shell = document.querySelector(".app-wrapper-web");
  if (shell) {
    const showingQr =
      document.querySelector('[data-testid="qrcode"]') ||
      document.querySelector('canvas[aria-label*="Scan"]') ||
      document.querySelector('[data-testid="intro-qr"]') ||
      document.querySelector('[data-testid="link-device-qrcode-container"]') ||
      document.querySelector('[data-testid="landing-window"]') ||
      document.querySelector('[data-testid="landing-wrapper"]');
    if (!showingQr) return true;
  }
  return false;
}

/** WA Web persists a device id in localStorage once the user has logged in. */
function isLoggedInLocalStorage(): boolean {
  try {
    const ls = window.localStorage;
    return Boolean(
      ls.getItem("last-wid-md") ||
        ls.getItem("last-wid") ||
        ls.getItem("WAToken1") ||
        ls.getItem("WASecretBundle"),
    );
  } catch {
    return false;
  }
}

/**
 * On newer WhatsApp Web builds wa-js's `isReady` / `isFullReady` flags sometimes never
 * flip even though every API we use already works (heuristics for "main modules loaded"
 * lag behind WA's webpack reshuffles). The reality the user cares about is: the inbox
 * is rendered AND `WPP.chat` / `WPP.group` etc. respond. Treat that as ready, in addition
 * to the canonical wa-js flags.
 */
function wppHasNeededApis(wpp: WppApi): boolean {
  try {
    const w = wpp as unknown as Record<string, unknown>;
    const chat = w.chat as { sendTextMessage?: unknown } | undefined;
    const group = w.group as { getAllGroups?: unknown; getParticipants?: unknown } | undefined;
    const conn = w.conn as Record<string, unknown> | undefined;
    return Boolean(
      chat &&
        typeof chat.sendTextMessage === "function" &&
        group &&
        typeof group.getAllGroups === "function" &&
        typeof group.getParticipants === "function" &&
        conn,
    );
  } catch {
    return false;
  }
}

function waJsReadyEnough(wpp: WppApi): boolean {
  const root = wpp as WppApi & { isReady?: boolean; isFullReady?: boolean; isInjected?: boolean };
  if (root.isFullReady) return true;
  if (root.isReady && waConnSessionActive(wpp)) return true;
  if (root.isReady && waDomShowsInbox()) return true;
  // Fallback: on newer WA builds wa-js never sets `isReady` even though the inbox is
  // rendered and every API we call is wired. Trust *any* logged-in signal (DOM, wa-js
  // conn helpers, or the persistent localStorage device id) plus our API surface check.
  const loggedIn = waDomShowsInbox() || waConnSessionActive(wpp) || isLoggedInLocalStorage();
  if (loggedIn && wppHasNeededApis(wpp)) return true;
  return false;
}

function readinessSnapshot(wpp: WppApi): Record<string, unknown> {
  const root = wpp as WppApi & {
    isReady?: boolean;
    isFullReady?: boolean;
    isInjected?: boolean;
    webpack?: { isReady?: boolean; isFullReady?: boolean; isInjected?: boolean };
  };
  const w = wpp as unknown as Record<string, unknown>;
  const chat = w.chat as { sendTextMessage?: unknown } | undefined;
  const group = w.group as { getAllGroups?: unknown; getParticipants?: unknown } | undefined;
  const conn = w.conn as Record<string, unknown> | undefined;
  return {
    "WPP.version": (wpp as { version?: unknown }).version,
    "WPP.isInjected": root.isInjected,
    "WPP.isReady": root.isReady,
    "WPP.isFullReady": root.isFullReady,
    "WPP.webpack.isInjected": root.webpack?.isInjected,
    "WPP.webpack.isReady": root.webpack?.isReady,
    "WPP.webpack.isFullReady": root.webpack?.isFullReady,
    "chat.sendTextMessage": typeof chat?.sendTextMessage,
    "group.getAllGroups": typeof group?.getAllGroups,
    "group.getParticipants": typeof group?.getParticipants,
    "conn.exists": Boolean(conn),
    "conn.isAuthenticated()": (() => {
      try {
        const fn = conn?.isAuthenticated as (() => boolean) | undefined;
        return typeof fn === "function" ? fn.call(conn) : "n/a";
      } catch (e) {
        return `threw:${e instanceof Error ? e.message : String(e)}`;
      }
    })(),
    "conn.isMainReady()": (() => {
      try {
        const fn = conn?.isMainReady as (() => boolean) | undefined;
        return typeof fn === "function" ? fn.call(conn) : "n/a";
      } catch (e) {
        return `threw:${e instanceof Error ? e.message : String(e)}`;
      }
    })(),
    "conn.isMainLoaded()": (() => {
      try {
        const fn = conn?.isMainLoaded as (() => boolean) | undefined;
        return typeof fn === "function" ? fn.call(conn) : "n/a";
      } catch (e) {
        return `threw:${e instanceof Error ? e.message : String(e)}`;
      }
    })(),
    waDomShowsInbox: waDomShowsInbox(),
    waConnSessionActive: waConnSessionActive(wpp),
    isLoggedInLocalStorage: isLoggedInLocalStorage(),
    wppHasNeededApis: wppHasNeededApis(wpp),
    waJsReadyEnough: waJsReadyEnough(wpp),
  };
}

async function handle(req: PageRequest): Promise<PageResponse<unknown>> {
  dbg("handle: request received, type=", req.type);
  // Give wa-js a moment to attach globalThis.WPP after the bundle's IIFE runs —
  // first ping otherwise races the page-world boot.
  const wpp = req.type === "ping" || req.type === "waitReady" ? await awaitWpp(8_000) : getWpp();

  switch (req.type) {
    case "ping":
      dbg("ping: WPP version=", wpp.version);
      return {
        ok: true,
        data: { pong: true, waJs: wpp.version },
      };
    case "getLoginState": {
      try {
        const authenticated = waConnSessionActive(wpp);
        return { ok: true, data: { authenticated } };
      } catch {
        return { ok: true, data: { authenticated: false } };
      }
    }
    case "waitReady": {
      const timeout = req.timeoutMs ?? 60_000;
      const startedAt = Date.now();
      dbg("waitReady: starting, timeout=", timeout, "initial snapshot=", readinessSnapshot(wpp));
      return await new Promise((resolve) => {
        let settled = false;
        let poll: ReturnType<typeof setInterval> | undefined;
        let pollTick = 0;
        const finish = (res: PageResponse<{ ready: boolean }>): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (poll !== undefined) clearInterval(poll);
          const elapsed = Date.now() - startedAt;
          if (res.ok) {
            dbg("waitReady: resolved ready=true after", elapsed, "ms, snapshot=", readinessSnapshot(wpp));
          } else {
            dbgErr(
              "waitReady: resolved with error after",
              elapsed,
              "ms:",
              res.error,
              "final snapshot=",
              readinessSnapshot(wpp),
            );
          }
          resolve(res);
        };
        const timer = setTimeout(() => {
          if (waJsReadyEnough(wpp)) {
            finish({ ok: true, data: { ready: true } });
            return;
          }
          // Last-chance fallback: any logged-in signal + wa-js APIs available is enough.
          if (
            (waDomShowsInbox() || waConnSessionActive(wpp) || isLoggedInLocalStorage()) &&
            wppHasNeededApis(wpp)
          ) {
            finish({ ok: true, data: { ready: true } });
            return;
          }
          const root = wpp as WppApi & { isReady?: boolean; isFullReady?: boolean; isInjected?: boolean };
          if (
            waDomShowsInbox() &&
            (root.isReady === true || root.isFullReady === true || root.isInjected === true)
          ) {
            finish({ ok: true, data: { ready: true } });
            return;
          }
          finish({
            ok: false,
            error:
              "WhatsApp Web APIs did not become ready in time. Refresh the tab, update @wppconnect/wa-js if your WhatsApp Web build is newer, then try Connect again.",
          });
        }, timeout);
        try {
          if (waJsReadyEnough(wpp)) {
            finish({ ok: true, data: { ready: true } });
            return;
          }
          poll = setInterval(() => {
            pollTick++;
            const ready = waJsReadyEnough(wpp);
            // Log every ~2s (every 5 ticks at 400ms) so the console shows progress
            // without flooding it.
            if (pollTick % 5 === 0 || ready) {
              dbg("waitReady: poll tick", pollTick, "ready=", ready, "snapshot=", readinessSnapshot(wpp));
            }
            if (ready) finish({ ok: true, data: { ready: true } });
          }, 400);
          const L = (wpp as unknown as { loader?: { onFullReady?: (cb: () => void) => void; onReady?: (cb: () => void) => void } })
            .loader;
          if (L && typeof L.onFullReady === "function") {
            dbg("waitReady: subscribing to WPP.loader.onFullReady");
            L.onFullReady(() => {
              dbg("waitReady: WPP.loader.onFullReady fired");
              finish({ ok: true, data: { ready: true } });
            });
          } else {
            dbg("waitReady: WPP.loader.onFullReady not available");
          }
          if (L && typeof L.onReady === "function") {
            dbg("waitReady: subscribing to WPP.loader.onReady");
            L.onReady(() => {
              dbg("waitReady: WPP.loader.onReady fired, readyEnough=", waJsReadyEnough(wpp));
              if (waJsReadyEnough(wpp)) finish({ ok: true, data: { ready: true } });
            });
          } else {
            dbg("waitReady: WPP.loader.onReady not available");
          }
          const wp = wpp as unknown as { webpack?: { onReady?: (cb: () => void, delay?: number) => void } };
          if (wp.webpack && typeof wp.webpack.onReady === "function") {
            dbg("waitReady: subscribing to WPP.webpack.onReady");
            wp.webpack.onReady(() => {
              dbg("waitReady: WPP.webpack.onReady fired, readyEnough=", waJsReadyEnough(wpp));
              if (waJsReadyEnough(wpp)) finish({ ok: true, data: { ready: true } });
            });
          } else {
            dbg("waitReady: WPP.webpack.onReady not available");
          }
        } catch (e) {
          dbgErr("waitReady: subscribe step threw", e);
          finish({ ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      });
    }
    case "listGroups": {
      const list = await listGroupRows(wpp);
      return { ok: true, data: { groups: list } };
    }
    case "getParticipants": {
      const includeAdmins = req.includeAdmins === true;
      const parts = await wpp.group.getParticipants(req.groupId);
      const raw = (parts ?? []).filter(Boolean) as { id: unknown; isAdmin?: boolean; isSuperAdmin?: boolean }[];
      const filtered = includeAdmins ? raw : raw.filter((p) => !p.isAdmin && !p.isSuperAdmin);
      const rows = await mapPool(filtered, ENRICH_CONCURRENCY, (p) => enrichParticipant(wpp, p));
      return { ok: true, data: { participants: rows } };
    }
    case "sendText": {
      await wpp.chat.sendTextMessage(req.wid, req.text);
      return { ok: true, data: { sent: true } };
    }
    default:
      return { ok: false, error: "Unknown request" };
  }
}

window.addEventListener(
  "message",
  (ev: MessageEvent) => {
    const d = ev.data as BridgeEnvelope | undefined;
    if (!d || d.ns !== PAGE_MSG_NS || !d.id || !d.req) return;
    const { id, req } = d;
    void (async () => {
      try {
        const res = await handle(req);
        reply(id, res);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        dbgErr("handle threw for req", req, ":", e);
        reply(id, { ok: false, error: msg });
      }
    })();
  },
  false,
);

dbg("page-bridge ready, listening for window messages");
