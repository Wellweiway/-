"use strict";

(function installPwaUpdatePrompt() {
  if (!("serviceWorker" in navigator) ||
      !(location.protocol === "https:" || location.hostname === "localhost" ||
        location.hostname === "127.0.0.1")) return;

  let registration = null;
  let updateRequested = false;
  let reloading = false;
  let reloadRequired = false;
  const wasControlledAtLoad = !!navigator.serviceWorker.controller;

  const banner = document.createElement("div");
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");
  banner.style.cssText = [
    "display:none", "position:fixed", "z-index:11000",
    "left:12px", "right:12px",
    "bottom:calc(86px + env(safe-area-inset-bottom))",
    "padding:12px 14px", "border:1px solid #9bc9e8",
    "border-radius:14px", "background:#1a2330", "color:#edf2f8",
    "box-shadow:0 8px 24px rgba(0,0,0,.35)",
    "font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif"
  ].join(";");

  const message = document.createElement("span");
  message.textContent = "台股研究有可用更新。更新前請先完成尚未儲存的輸入。";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "更新 App";
  button.style.cssText = "min-height:44px;max-width:100%;margin-left:12px;padding:9px 12px;border:0;border-radius:9px;background:#9bc9e8;color:#111722;font-weight:700;line-height:1.35;white-space:normal;touch-action:manipulation";
  button.addEventListener("click", () => {
    if (reloadRequired) {
      if (!window.confirm("其他分頁已完成 App 更新。請先確認目前頁面沒有尚未儲存的輸入，確定重新載入嗎？")) return;
      window.location.reload();
      return;
    }
    if (!registration || !registration.waiting || updateRequested) return;
    if (!window.confirm("更新會重新載入目前頁面。請先確認沒有尚未儲存的輸入，確定現在更新嗎？")) return;
    updateRequested = true;
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
  });
  banner.append(message, button);
  document.addEventListener("DOMContentLoaded", () => {
    if (document.body) document.body.appendChild(banner);
  });

  function showIfWaiting() {
    if (registration && registration.waiting && navigator.serviceWorker.controller) {
      banner.style.display = "block";
    }
  }

  function watchInstallingWorker(worker) {
    if (!worker || typeof worker.addEventListener !== "function") return;
    const checkInstalled = () => {
      if (worker.state === "installed") showIfWaiting();
    };
    worker.addEventListener("statechange", checkInstalled);
    // The worker may already be installing when register() resolves and before
    // the updatefound listener is attached.
    checkInstalled();
  }

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (updateRequested) {
      if (reloading) return;
      reloading = true;
      window.location.reload();
      return;
    }
    if (!wasControlledAtLoad || reloadRequired) return;
    reloadRequired = true;
    message.textContent = "App 已在其他分頁更新。請先完成目前輸入，再重新載入以使用最新版。";
    button.textContent = "重新載入 App";
    banner.style.display = "block";
  });

  window.addEventListener("load", async () => {
    try {
      registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
      showIfWaiting();
      watchInstallingWorker(registration.installing);
      registration.addEventListener("updatefound", () => {
        watchInstallingWorker(registration.installing);
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && navigator.onLine &&
            registration && typeof registration.update === "function") {
          registration.update().catch(error =>
            console.warn("檢查 App 更新失敗", error));
        }
      });
    } catch (error) {
      console.warn("離線 App 外殼註冊失敗", error);
    }
  });
})();
