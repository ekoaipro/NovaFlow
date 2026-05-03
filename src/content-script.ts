import type { BridgeEnvelope, LogEnvelope, PageRequest, PageResponse } from "./protocol";
import { LOG_MSG_NS, PAGE_MSG_NS } from "./protocol";

declare global {
  interface Window {
    __novaflowCsAttached?: boolean;
  }
}

/** Result of a lightweight DOM check (no page inject). */
type WaLoginProbe = "logged_in" | "qr_or_login" | "unknown";

/**
 * Detect main chat UI vs QR / pairing landing. Selectors follow current WhatsApp Web
 * patterns and degrade to `unknown` when the page is still loading.
 */
function probeWhatsAppLoginUi(): WaLoginProbe {
  if (document.querySelector('[data-testid="chatlist-header"]')) return "logged_in";
  if (document.querySelector('[data-testid="chat-list-search"]')) return "logged_in";
  if (document.querySelector('[data-testid="chatlist"]')) return "logged_in";

  const qrOrLanding =
    document.querySelector('[data-testid="qrcode"]') ||
    document.querySelector('[data-testid="intro-qr"]') ||
    document.querySelector('[data-testid="qr-code"]') ||
    document.querySelector('[data-testid="link-device-qrcode-container"]') ||
    document.querySelector('[data-testid="landing-window"]') ||
    document.querySelector('[data-testid="landing-wrapper"]') ||
    document.querySelector('[data-testid="landing-header-logo"]');
  if (qrOrLanding) return "qr_or_login";

  /* Pairing / QR shell: app wrapper + WA logo but no chat UI (matches logged-out web.whatsapp.com snapshots). */
  const shell = document.querySelector(".app-wrapper-web");
  if (shell && document.querySelector('[data-testid="wa-logo"]')) return "qr_or_login";

  return "unknown";
}

/** Avoid duplicate listeners if manifest + programmatic injection both run. */
if (!window.__novaflowCsAttached) {
  const INJECTED = "injected.js";
  const CS_LOG = "[NovaFlow:cs]";
  const csDbg = (...args: unknown[]): void => {
    try {
      console.log(CS_LOG, ...args);
    } catch {
      /* noop */
    }
  };
  const csErr = (...args: unknown[]): void => {
    try {
      console.error(CS_LOG, ...args);
    } catch {
      /* noop */
    }
  };
  csDbg("content-script attaching, location=", location.href);

  // Relay diagnostic logs from the page world (where WA Web hijacks console) here,
  // since the isolated-world content-script `console` is untouched.
  window.addEventListener(
    "message",
    (ev: MessageEvent) => {
      const d = ev.data as LogEnvelope | undefined;
      if (!d || d.ns !== LOG_MSG_NS) return;
      try {
        const fn = d.level === "error" ? console.error : console.log;
        fn.apply(console, d.args ?? []);
      } catch {
        /* noop */
      }
    },
    false,
  );

  let injectPromise: Promise<void> | null = null;
  /** First bridge call waits for layout; later calls reuse inject (avoids ~45s × N per Connect). */
  let didInitialShellWait = false;

  /**
   * Wait until the main WhatsApp Web shell exists (webpack + layout ready) before
   * injecting the page bridge. Order: current WA DOM (from live page / saved snapshots),
   * then legacy class paths used by older SendBulk-style extensions.
   */
  function isWhatsAppShellVisible(): boolean {
    return Boolean(
      document.querySelector('[data-testid="chatlist-header"]') ||
        document.querySelector('[data-testid="chat-list-search"]') ||
        document.querySelector('[data-testid="chatlist"]') ||
        document.querySelector(".app-wrapper-web") ||
        document.querySelector("#app .two") ||
        document.querySelector("#app > div > div > div._2QgSC") ||
        document.querySelector("#app > div > div > div.snyj76hw.an6tjemt.jbm6vef4.bbl9m3t3.ora14ekb.nv3qcefw") ||
        document.querySelector("#app > div > div > div._2Ts6i._3RGKj") ||
        document.querySelector("#app > div > div > div._2Ts6i._2xAQV") ||
        document.querySelector("#app > div > div > div._2Ts6i._1xFRo") ||
        document.querySelector("#app > div > div > div._2Ts6i._2xAQV > div") ||
        document.querySelector("#app > div > div > div._2Ts6i._1xFRo > span") ||
        document.querySelector('div[tabindex="-1"]') ||
        document.querySelectorAll('[class*="Two"]').length > 1,
    );
  }

  async function waitForShell(maxMs: number): Promise<void> {
    const start = Date.now();
    csDbg("waitForShell: starting, maxMs=", maxMs);
    while (!isWhatsAppShellVisible() && Date.now() - start < maxMs) {
      await new Promise((r) => setTimeout(r, 450));
    }
    csDbg(
      "waitForShell: done after",
      Date.now() - start,
      "ms, shellVisible=",
      isWhatsAppShellVisible(),
    );
  }

  /** Wait until injected.js has executed (listener registered) before postMessage. */
  function ensureInjected(): Promise<void> {
    if (injectPromise) return injectPromise;
    csDbg("ensureInjected: appending injected.js");
    injectPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = chrome.runtime.getURL(INJECTED);
      s.onload = (): void => {
        csDbg("ensureInjected: injected.js onload fired");
        s.remove();
        // Let the IIFE + wa-js bootstrap run before first bridge message.
        setTimeout(() => resolve(), 400);
      };
      s.onerror = (e): void => {
        csErr("ensureInjected: failed to load injected.js", e);
        reject(new Error("Failed to load injected.js (check web_accessible_resources)."));
      };
      (document.head || document.documentElement).appendChild(s);
    });
    return injectPromise;
  }

  function askPage<T>(req: PageRequest, timeoutMs = 120_000): Promise<PageResponse<T>> {
    return new Promise((resolve, reject) => {
      const id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const sentAt = Date.now();
      csDbg("askPage: posting req", req, "id=", id);
      const onMsg = (ev: MessageEvent): void => {
        const d = ev.data as BridgeEnvelope | undefined;
        if (!d || d.ns !== PAGE_MSG_NS || d.id !== id) return;
        if (d.res === undefined) return;
        window.removeEventListener("message", onMsg);
        clearTimeout(timer);
        csDbg("askPage: response after", Date.now() - sentAt, "ms, ok=", d.res.ok);
        resolve(d.res as PageResponse<T>);
      };
      const timer = window.setTimeout(() => {
        window.removeEventListener("message", onMsg);
        csErr("askPage: BRIDGE TIMEOUT after", Date.now() - sentAt, "ms, req=", req);
        reject(new Error("Bridge timeout"));
      }, timeoutMs);
      window.addEventListener("message", onMsg, false);
      const payload: BridgeEnvelope = { ns: PAGE_MSG_NS, id, req };
      window.postMessage(payload, "*");
    });
  }

  async function bridge<T>(req: PageRequest): Promise<PageResponse<T>> {
    csDbg("bridge: req.type=", req.type, "didInitialShellWait=", didInitialShellWait);
    if (!didInitialShellWait) {
      await waitForShell(45_000);
      didInitialShellWait = true;
    }
    await ensureInjected();
    return askPage<T>(req);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.nova !== "v1") return false;
    const { cmd, payload } = message as { cmd: string; payload?: PageRequest };
    if (cmd === "probeLogin") {
      sendResponse({ ok: true, state: probeWhatsAppLoginUi() });
      return false;
    }
    if (cmd === "bridge") {
      void bridge(payload ?? { type: "ping" })
        .then((res) => sendResponse({ ok: true, res }))
        .catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
    return false;
  });

  window.__novaflowCsAttached = true;
}
