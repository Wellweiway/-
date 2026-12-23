#!/usr/bin/env python3
"""Regression tests for the Firebase-disconnected preview builder."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.build_preview import (  # noqa: E402
    PREVIEW_GUIDANCE,
    SYNC_GUIDANCE,
    REQUIRED_FILES,
    build_preview,
)


def write(path: Path, content: str = "fixture") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")



def assert_preview_assets_are_workflow_triggers(workflow: str) -> None:
    for relative in REQUIRED_FILES:
        if relative.startswith("data/latest/"):
            marker = '"data/latest/**"'
        elif relative.startswith("icon-"):
            marker = '"icon-*.png"'
        else:
            marker = '"' + relative + '"'
        assert marker in workflow, (
            "preview workflow must rebuild when a required asset changes: " + relative
        )


def main() -> None:
    worker = (ROOT / "sw.js").read_text(encoding="utf-8")
    assert "data/latest/" in worker
    assert "X-App-Data-Cache" in worker
    assert "taiwan-stock-app-shell-v8" in worker
    offline_docs = (ROOT / "docs" / "PWA-OFFLINE-CACHE.md").read_text(encoding="utf-8")
    assert "taiwan-stock-app-shell-v8" in offline_docs
    assert "taiwan-stock-app-shell-v7" not in offline_docs
    assert "price-alerts.js" in worker
    assert "stock-screener.js" in worker
    assert "cross-tab-change-guard.js" in worker
    assert "industry-heatmap.js" in worker
    assert "taiwan-stock-public-data-v1" in worker
    assert "public-data-snapshot.js" in worker
    assert "cache-first" not in worker.lower() or "cachedPublicSnapshot" in worker
    assert "data/history/" not in worker
    assert "firebase-config.js" not in worker
    assert "firebase-sync.js" not in worker
    assert "localStorage" not in worker
    app_html = (ROOT / "index.html").read_text(encoding="utf-8")
    assert '<script src="manual-backup.js"></script>' in app_html
    assert '<script src="cross-tab-change-guard.js"></script>' in app_html
    assert '<script src="pwa-update.js"></script>' in app_html
    assert 'type: "SKIP_WAITING"' in (ROOT / "pwa-update.js").read_text(encoding="utf-8")
    workflow = (ROOT / ".github" / "workflows" / "safe-hosting-preview.yml").read_text(encoding="utf-8")
    assert_preview_assets_are_workflow_triggers(workflow)
    assert "vars.FIREBASE_PREVIEW_PROJECT_ID" in workflow
    assert "secrets.FIREBASE_PREVIEW_SERVICE_ACCOUNT" in workflow
    assert 'if [ "$FIREBASE_PREVIEW_PROJECT_ID" = "taiwan-stock-research-7d037" ]' in workflow
    assert 'credentials.get("project_id") != os.environ["FIREBASE_PREVIEW_PROJECT_ID"]' in workflow
    assert 'firebase hosting:channel:deploy "$PREVIEW_CHANNEL"' in workflow
    assert '--project "$FIREBASE_PREVIEW_PROJECT_ID"' in workflow
    assert 'echo "FIREBASE_PREVIEW_PROJECT_ID=$FIREBASE_PREVIEW_PROJECT_ID" >> "$GITHUB_ENV"' in workflow

    hosting_config = json.loads((ROOT / "firebase.preview.json").read_text(encoding="utf-8"))
    hosting = hosting_config.get("hosting", {})
    assert hosting.get("public") == "preview-dist"
    headers = hosting.get("headers", [])
    assert any(
        item.get("source") == "**"
        and any(
            header.get("key") == "X-Robots-Tag"
            and header.get("value") == "noindex, nofollow"
            for header in item.get("headers", [])
        )
        for item in headers
    )

    with tempfile.TemporaryDirectory() as temporary:
        source = Path(temporary) / "source"
        output = source / "preview-dist"

        html = f"""<!doctype html>
<html lang="zh-Hant">
<head><title>Preview test</title></head>
<body>
<p>{SYNC_GUIDANCE}</p>
<script src="numeric-values.js"></script>
<script src="costs.js"></script>
<script src="holdings-risk.js"></script>
<script src="market-overview.js"></script>
<script src="research-scoring.js"></script>
<script src="technical-indicators.js"></script>
<script src="price-alerts.js"></script>
<script src="stock-screener.js"></script>
<script src="manual-backup.js"></script>
<script src="industry-heatmap.js"></script>
<script src="r2-history.js"></script>
<script src="portfolio-data-status.js"></script>
<script src="public-data-snapshot.js"></script>
<script src="holdings-image-import.js"></script>
<script src="cross-tab-change-guard.js"></script>
<script src="pwa-update.js"></script>
<script src="https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/13.5.1/firebase-auth-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore-compat.js"></script>
<script src="firebase-config.js"></script>
<script src="firebase-sync.js"></script>
</body></html>
"""
        write(source / "index.html", html)
        for name in (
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
            "sw.js",
            "pwa-update.js",
            "cross-tab-change-guard.js",
            "icon-180.png",
            "icon-192.png",
            "icon-512.png",
            "data/meta.json",
            "data/status.json",
            "data/series/closes.json",
        ):
            write(source / name)

        write(
            source / "manifest.json",
            json.dumps(
                {
                    "name": "台股研究",
                    "short_name": "台股研究",
                    "start_url": "./",
                    "icons": [],
                },
                ensure_ascii=False,
            ),
        )
        write(source / "data/latest/twse_price.json", '{"data": []}')
        write(source / "data/history/should-not-copy.json", "{}")

        result = build_preview(source, output)

        preview_html = (output / "index.html").read_text(encoding="utf-8")
        assert (output / "sw.js").is_file()
        assert (output / "pwa-update.js").is_file()
        assert (output / "cross-tab-change-guard.js").is_file()
        assert (output / "numeric-values.js").is_file()
        assert PREVIEW_GUIDANCE in preview_html
        assert "safePreviewBanner" in preview_html
        assert 'name="robots" content="noindex,nofollow"' in preview_html
        assert "firebase-config.js" not in preview_html
        assert "firebase-sync.js" not in preview_html
        assert "firebasejs/" not in preview_html
        assert not (output / "firebase-config.js").exists()
        assert not (output / "firebase-sync.js").exists()
        assert (output / "data/latest/twse_price.json").is_file()
        assert (output / "data/series/closes.json").is_file()
        assert (output / "portfolio-data-status.js").is_file()
        assert (output / "public-data-snapshot.js").is_file()
        assert (output / "holdings-image-import.js").is_file()
        assert (output / "holdings-management.js").is_file()
        assert (output / "manual-backup.js").is_file()
        assert (output / "price-alerts.js").is_file()
        assert (output / "stock-screener.js").is_file()
        assert (output / "industry-heatmap.js").is_file()
        assert (output / "market-overview.js").is_file()
        assert not (output / "data/history").exists()

        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        assert manifest["short_name"] == "研究預覽"
        assert manifest["name"] == "台股研究安全預覽版"
        assert result["firebase_script_tags_removed"] == 5

    print(
        "PASS: safe preview strips Firebase Auth/Firestore, labels preview-only storage, "
        "keeps app data assets, and excludes historical archive folders"
    )


if __name__ == "__main__":
    main()
