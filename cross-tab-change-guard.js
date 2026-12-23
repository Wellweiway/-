"use strict";
(function installCrossTabChangeGuard() {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function" ||
      typeof document === "undefined" || typeof document.createElement !== "function") return;
  const labels = { hd: "持股", wl: "自選股", tg: "目標價／停損", pa: "價格提醒", sc: "選股條件" };
  const keys = Object.keys(labels);
  const banner = document.createElement("aside");
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");
  banner.style.cssText = [
    "display:none", "position:fixed", "z-index:12000", "left:12px", "right:12px",
    "bottom:calc(12px + env(safe-area-inset-bottom))", "padding:12px 14px",
    "border:1px solid #e2b56d", "border-radius:14px", "background:#302719",
    "color:#fff3d8", "box-shadow:0 8px 24px rgba(0,0,0,.35)",
    "font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif"
  ].join(";");
  const message = document.createElement("span");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "重新載入資料";
  button.style.cssText = "min-height:44px;max-width:100%;margin-left:12px;padding:9px 12px;border:0;border-radius:9px;background:#f0c77d;color:#211a10;font-weight:700;line-height:1.35;white-space:normal;touch-action:manipulation";
  button.addEventListener("click", () => {
    if (!window.confirm("其他分頁已修改本機資料。重新載入會捨棄目前分頁尚未儲存的輸入，請先確認已保存，確定重新載入嗎？")) return;
    window.location.reload();
  });
  banner.append(message, button);
  function show(event) {
    if (!event || (event.key !== null && !keys.includes(event.key))) return;
    const changed = event.key === null ? "網站儲存資料" : labels[event.key];
    message.textContent = "偵測到其他分頁已變更「" + changed + "」。為避免舊畫面覆蓋新資料，請先完成目前輸入，再重新載入。";
    banner.style.display = "block";
  }
  window.addEventListener("storage", show);
  if (document.body) document.body.appendChild(banner);
  else document.addEventListener("DOMContentLoaded", () => {
    if (document.body) document.body.appendChild(banner);
  });
})();
