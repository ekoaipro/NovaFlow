/**
 * NovaFlow service worker — no third-party analytics.
 */
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    void chrome.storage.local.set({ novaflowInstalledAt: Date.now() });
  }
});

/** Track WhatsApp Web tab loads so the popup can treat the session as warm (optional UX hint). */
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const u = tab.url ?? "";
  if (!u.startsWith("https://web.whatsapp.com/")) return;
  void chrome.storage.local.set({ novaflowWaHostLastComplete: Date.now() });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.nova !== "v1") return false;
  if (message.cmd === "openWhatsApp") {
    void chrome.tabs.create({ url: "https://web.whatsapp.com/" }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.cmd === "ensureContentScript" && typeof message.tabId === "number") {
    void (async () => {
      try {
        const tabId = message.tabId;
        const tab = await chrome.tabs.get(tabId);
        const url = tab.url ?? "";
        if (!url.startsWith("https://web.whatsapp.com/")) {
          sendResponse({ ok: false, error: "That tab is not WhatsApp Web." });
          return;
        }
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: false },
          files: ["content-script.js"],
        });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }
  if (message.cmd === "getActiveWaTab") {
    void (async () => {
      try {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        const waTabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
        const matchActive = waTabs.find((x) => x.id === active?.id);
        const t = matchActive ?? waTabs[0];
        const url = t?.url ?? "";
        const ok = Boolean(t?.id && url.startsWith("https://web.whatsapp.com/"));
        sendResponse({ ok, tabId: t?.id, url });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }
  if (message.cmd === "forwardToTab" && typeof message.tabId === "number") {
    chrome.tabs.sendMessage(message.tabId, message.inner, (resp) => {
      const err = chrome.runtime.lastError;
      if (err) sendResponse({ ok: false, error: err.message });
      else sendResponse(resp);
    });
    return true;
  }
  return false;
});
