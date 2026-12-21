#!/usr/bin/env python3
"""Build a safe, Firebase-disconnected static preview for PR review."""

from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "preview-dist"

SYNC_GUIDANCE = (
    "持股、自選與目標價預設保存在本機；登入 Google 後可按「重新比較雲端資料」手動備份／同步。"
    "兩邊資料不同時會先暫停並讓你選擇，不會直接覆蓋。尚未備份前，清除網站資料或換手機可能會遺失。"
    "Safari 與「加入主畫面」的 App 資料是分開的，請固定使用其中一個。"
)

PREVIEW_GUIDANCE = (
    "安全預覽版：持股、自選與目標價只保存在目前瀏覽器。"
    "Google 登入及雲端同步已停用，這個預覽網址不會連接正式 Firebase 或寫入正式帳號資料。"
    "請勿把此預覽版當成正式資料備份。"
)

REQUIRED_FILES = (
    "index.html",
    "sw.js",
    "pwa-update.js",
    "cross-tab-change-guard.js",
    "numeric-values.js",
    "costs.js",
    "holdings-risk.js",
    "market-overview.js",
    "research-scoring.js",
    "technical-indicators.js",
    "r2-history.js",
    "portfolio-data-status.js",
    "public-data-snapshot.js",
    "holdings-image-import.js",
    "holdings-management.js",
    "manual-backup.js",
    "price-alerts.js",
    "stock-screener.js",
    "industry-heatmap.js",
    "manifest.json",
    "icon-180.png",
    "icon-192.png",
    "icon-512.png",
    "data/meta.json",
    "data/status.json",
    "data/series/closes.json",
)

FIREBASE_SCRIPT = re.compile(
    r"\s*<script\b[^>]*\bsrc\s*=\s*(['\"])(?:"
    r"https://www\.gstatic\.com/firebasejs/[^'\"]+|"
    r"firebase-config\.js|firebase-sync\.js"
    r")\1[^>]*>\s*</script\s*>",
    re.IGNORECASE,
)


def build_preview(root: Path = ROOT, output: Path = OUTPUT) -> dict[str, Any]:
    root = Path(root).resolve()
    output = Path(output).resolve()

    if output.name != "preview-dist" or root not in output.parents:
        raise ValueError("Preview output must be a child directory named preview-dist.")
    if output.is_symlink():
        raise ValueError("Refusing to replace a symlink as preview output.")

    missing = [relative for relative in REQUIRED_FILES if not (root / relative).is_file()]
    latest_dir = root / "data" / "latest"
    if not latest_dir.is_dir() or not any(latest_dir.glob("*.json")):
        missing.append("data/latest/*.json")
    if missing:
        raise FileNotFoundError("Missing preview inputs: " + ", ".join(missing))

    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)

    for relative in REQUIRED_FILES:
        destination = output / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / relative, destination)

    shutil.copytree(latest_dir, output / "data" / "latest")

    html_path = output / "index.html"
    html = html_path.read_text(encoding="utf-8")

    html, removed_scripts = FIREBASE_SCRIPT.subn("", html)
    remaining_sources = re.findall(
        r"<script\b[^>]*\bsrc\s*=\s*(['\"])(.*?)\1",
        html,
        re.IGNORECASE,
    )
    remaining_sources = [source for _, source in remaining_sources]
    forbidden = [
        source for source in remaining_sources
        if "firebase" in source.lower() or "gstatic.com/firebasejs" in source.lower()
    ]
    if forbidden or removed_scripts < 5:
        raise RuntimeError(
            "Safe preview expected to remove all 5 Firebase SDK/config/sync script tags; "
            f"removed={removed_scripts}, remaining={forbidden}"
        )

    if SYNC_GUIDANCE not in html:
        raise RuntimeError("The expected manual-sync guidance was not found in index.html.")
    html = html.replace(SYNC_GUIDANCE, PREVIEW_GUIDANCE, 1)

    body_match = re.search(r"<body\b[^>]*>", html, re.IGNORECASE)
    if not body_match:
        raise RuntimeError("index.html has no body element.")
    banner = (
        '<aside id="safePreviewBanner" role="note" '
        'style="position:sticky;top:0;z-index:9999;padding:10px 14px;'
        'background:#e8edf2;color:#263746;border-bottom:1px solid #cbd5df;'
        'font:14px/1.5 system-ui,sans-serif;text-align:center">'
        "<strong>安全預覽環境</strong>｜Google 登入與雲端同步已停用；不會連接正式 Firebase。"
        "</aside>"
    )
    html = html[: body_match.end()] + banner + html[body_match.end() :]

    if "</head>" not in html.lower():
        raise RuntimeError("index.html has no closing head element.")
    html = re.sub(
        r"</head>",
        '<meta name="robots" content="noindex,nofollow"></head>',
        html,
        count=1,
        flags=re.IGNORECASE,
    )
    html_path.write_text(html, encoding="utf-8")

    manifest_path = output / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["name"] = "台股研究安全預覽版"
    manifest["short_name"] = "研究預覽"
    manifest["start_url"] = "./"
    manifest["scope"] = "./"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    (output / "robots.txt").write_text(
        "User-agent: *\nDisallow: /\n",
        encoding="utf-8",
    )

    forbidden_files = ("firebase-config.js", "firebase-sync.js")
    leaked = [name for name in forbidden_files if (output / name).exists()]
    if leaked:
        raise RuntimeError("Firebase integration files leaked into preview: " + ", ".join(leaked))

    files = [path for path in output.rglob("*") if path.is_file()]
    total_bytes = sum(path.stat().st_size for path in files)
    return {
        "output": str(output),
        "file_count": len(files),
        "total_bytes": total_bytes,
        "firebase_script_tags_removed": removed_scripts,
    }


if __name__ == "__main__":
    result = build_preview()
    print(
        "PASS: isolated preview built "
        f"({result['file_count']} files, {result['total_bytes']:,} bytes; "
        f"removed {result['firebase_script_tags_removed']} Firebase script tags)"
    )
