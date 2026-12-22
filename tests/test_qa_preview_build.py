#!/usr/bin/env python3
"""Regression tests for the Firebase-connected QA preview builder."""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.build_preview import REQUIRED_FILES  # noqa: E402
from scripts.build_qa_preview import (  # noqa: E402
    QA_GUIDANCE,
    SYNC_GUIDANCE,
    build_qa_preview,
    validate_config,
)


def write(path: Path, content: str = "fixture") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def fixture() -> Path:
    source = Path(tempfile.mkdtemp()) / "source"
    html = f"""<!doctype html>
<html lang="zh-Hant">
<head><title>QA preview test</title></head>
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
        "firebase-sync.js",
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
            {"name": "台股研究", "short_name": "台股研究", "start_url": "./", "icons": []},
            ensure_ascii=False,
        ),
    )
    write(source / "data/latest/twse_price.json", '{"data": []}')
    write(source / "data/history/must-not-copy.json", "{}")
    return source


def test_rejects_production() -> None:
    try:
        validate_config(
            {
                "apiKey": "qa-test-key",
                "authDomain": "taiwan-stock-research-7d037.firebaseapp.com",
                "projectId": "taiwan-stock-research-7d037",
                "appId": "1:123:web:test",
                "messagingSenderId": "123",
            }
        )
    except ValueError:
        return
    raise AssertionError("Production Firebase project must be rejected.")


def test_rejects_mismatched_auth_domain() -> None:
    try:
        validate_config(
            {
                "apiKey": "qa-test-key",
                "authDomain": "wrong.firebaseapp.com",
                "projectId": "taiwan-stock-research-qa",
                "appId": "1:123:web:test",
                "messagingSenderId": "123",
            }
        )
    except ValueError:
        return
    raise AssertionError("Mismatched QA authDomain must be rejected.")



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
    workflow = (ROOT / ".github" / "workflows" / "qa-firebase-preview.yml").read_text(encoding="utf-8")
    assert_preview_assets_are_workflow_triggers(workflow)
    assert '"firebase-sync.js"' in workflow, "QA preview must rebuild when its Firebase sync module changes"
    assert "vars.FIREBASE_PREVIEW_PROJECT_ID" in workflow
    assert "vars.FIREBASE_PREVIEW_API_KEY" in workflow
    assert "vars.FIREBASE_PREVIEW_AUTH_DOMAIN" in workflow
    assert "vars.FIREBASE_PREVIEW_APP_ID" in workflow
    assert "vars.FIREBASE_PREVIEW_MESSAGING_SENDER_ID" in workflow
    assert "secrets.FIREBASE_PREVIEW_SERVICE_ACCOUNT" in workflow
    assert 'if [ "$FIREBASE_PREVIEW_PROJECT_ID" = "taiwan-stock-research-7d037" ]' in workflow
    assert 'firebase hosting:channel:deploy "$QA_CHANNEL"' in workflow
    assert '--project "$FIREBASE_PREVIEW_PROJECT_ID"' in workflow

    config = {
        "apiKey": "qa-public-browser-key",
        "authDomain": "taiwan-stock-research-qa.firebaseapp.com",
        "projectId": "taiwan-stock-research-qa",
        "appId": "1:123:web:qa-test",
        "messagingSenderId": "123",
    }

    with tempfile.TemporaryDirectory() as temporary:
        source = fixture()
        output = source / "qa-preview-dist"
        result = build_qa_preview(source, output, config)

        html = (output / "index.html").read_text(encoding="utf-8")
        config_js = (output / "firebase-config.js").read_text(encoding="utf-8")
        assert QA_GUIDANCE in html
        assert "qaPreviewBanner" in html
        assert 'name="robots" content="noindex,nofollow"' in html
        assert "firebase-auth-compat.js" in html
        assert "firebase-firestore-compat.js" in html
        assert "firebasejs/13.5.1/firebase-app-compat.js" in html
        assert "firebasejs/13.5.1/firebase-auth-compat.js" in html
        assert "firebasejs/13.5.1/firebase-firestore-compat.js" in html
        assert "firebase-config.js" in html
        assert "firebase-sync.js" in html
        assert "taiwan-stock-research-qa" in config_js
        assert "taiwan-stock-research-7d037" not in config_js
        assert (output / "firebase-sync.js").is_file()
        assert (output / "sw.js").is_file()
        assert (output / "pwa-update.js").is_file()
        assert (output / "numeric-values.js").is_file()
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
        assert result["project_id"] == "taiwan-stock-research-qa"

    test_rejects_production()
    test_rejects_mismatched_auth_domain()
    print(
        "PASS: QA preview retains Auth/Firestore sync but pins Firebase config to isolated "
        "project, rejects production project, and excludes historical archive"
    )


if __name__ == "__main__":
    main()
