#!/usr/bin/env python3
"""Build a QA preview connected only to a dedicated, non-production Firebase project."""

from __future__ import annotations

import json
import os
import re
import shutil
from pathlib import Path
from typing import Any, Mapping
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.build_preview import REQUIRED_FILES, SYNC_GUIDANCE  # noqa: E402

OUTPUT = ROOT / "qa-preview-dist"
PRODUCTION_PROJECT_ID = "taiwan-stock-research-7d037"

QA_GUIDANCE = (
    "QA 測試環境：資料預設保存在目前瀏覽器；登入 Google 後可手動比較與同步。"
    "雲端資料只屬於獨立測試 Firebase 專案，請勿放入正式持股或任何重要資料。"
)

PREVIEW_BANNER = (
    '<aside id="qaPreviewBanner" role="note" '
    'style="position:sticky;top:0;z-index:9999;padding:10px 14px;'
    'background:#fff1cc;color:#59451b;border-bottom:1px solid #e5cd8d;'
    'font:14px/1.5 system-ui,sans-serif;text-align:center">'
    "<strong>QA 測試環境</strong>｜Google 登入與雲端同步只連接獨立測試 Firebase 專案；"
    "請勿輸入正式投資資料。"
    "</aside>"
)


def validate_config(config: Mapping[str, Any]) -> dict[str, str]:
    required = (
        "apiKey",
        "authDomain",
        "projectId",
        "appId",
        "messagingSenderId",
    )
    missing = [key for key in required if not isinstance(config.get(key), str) or not config[key].strip()]
    if missing:
        raise ValueError("Missing Firebase QA config fields: " + ", ".join(missing))

    result = {key: str(config[key]).strip() for key in required}
    project_id = result["projectId"]

    if project_id == PRODUCTION_PROJECT_ID:
        raise ValueError("Production Firebase project is forbidden for QA preview.")
    if not re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", project_id):
        raise ValueError("Firebase QA project ID has an invalid format.")
    if result["authDomain"] != project_id + ".firebaseapp.com":
        raise ValueError("QA authDomain must match the isolated project's firebaseapp.com domain.")

    if "production" in project_id.lower() or "prod" in project_id.lower():
        raise ValueError("QA project ID must not be labelled as production.")

    return result


def config_from_env(env: Mapping[str, str] | None = None) -> dict[str, str]:
    env = os.environ if env is None else env
    return validate_config(
        {
            "apiKey": env.get("FIREBASE_PREVIEW_API_KEY", ""),
            "authDomain": env.get("FIREBASE_PREVIEW_AUTH_DOMAIN", ""),
            "projectId": env.get("FIREBASE_PREVIEW_PROJECT_ID", ""),
            "appId": env.get("FIREBASE_PREVIEW_APP_ID", ""),
            "messagingSenderId": env.get("FIREBASE_PREVIEW_MESSAGING_SENDER_ID", ""),
        }
    )


def build_qa_preview(
    root: Path = ROOT,
    output: Path = OUTPUT,
    firebase_config: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    root = Path(root).resolve()
    output = Path(output).resolve()
    config = validate_config(firebase_config if firebase_config is not None else config_from_env())

    if output.name != "qa-preview-dist" or root not in output.parents:
        raise ValueError("QA preview output must be a child directory named qa-preview-dist.")
    if output.is_symlink():
        raise ValueError("Refusing to replace a symlink as QA preview output.")

    missing = [relative for relative in REQUIRED_FILES if not (root / relative).is_file()]
    latest_dir = root / "data" / "latest"
    if not latest_dir.is_dir() or not any(latest_dir.glob("*.json")):
        missing.append("data/latest/*.json")
    sync_source = root / "firebase-sync.js"
    if not sync_source.is_file():
        missing.append("firebase-sync.js")
    if missing:
        raise FileNotFoundError("Missing QA preview inputs: " + ", ".join(missing))

    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)

    for relative in REQUIRED_FILES:
        destination = output / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / relative, destination)
    shutil.copytree(latest_dir, output / "data" / "latest")
    shutil.copy2(sync_source, output / "firebase-sync.js")

    html_path = output / "index.html"
    html = html_path.read_text(encoding="utf-8")
    if SYNC_GUIDANCE not in html:
        raise RuntimeError("The expected local/manual sync guidance was not found in index.html.")
    html = html.replace(SYNC_GUIDANCE, QA_GUIDANCE, 1)

    firebase_scripts = (
        "firebase-app-compat.js",
        "firebase-auth-compat.js",
        "firebase-firestore-compat.js",
    )
    for script in firebase_scripts:
        if script not in html:
            raise RuntimeError("Missing Firebase SDK script tag: " + script)
    if 'src="firebase-config.js"' not in html or 'src="firebase-sync.js"' not in html:
        raise RuntimeError("index.html must load Firebase QA config and sync code.")

    body_match = re.search(r"<body\b[^>]*>", html, re.IGNORECASE)
    if not body_match:
        raise RuntimeError("index.html has no body element.")
    html = html[: body_match.end()] + PREVIEW_BANNER + html[body_match.end() :]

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

    firebase_config_js = "window.firebaseConfig = " + json.dumps(
        config, ensure_ascii=False, separators=(",", ":")
    ) + ";\n"
    (output / "firebase-config.js").write_text(firebase_config_js, encoding="utf-8")

    manifest_path = output / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["name"] = "台股研究 QA 測試版"
    manifest["short_name"] = "研究 QA"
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

    if (output / "data" / "history").exists():
        raise RuntimeError("Historical backfill archive must not be copied into QA preview.")

    files = [path for path in output.rglob("*") if path.is_file()]
    total_bytes = sum(path.stat().st_size for path in files)
    return {
        "output": str(output),
        "file_count": len(files),
        "total_bytes": total_bytes,
        "project_id": config["projectId"],
    }


if __name__ == "__main__":
    result = build_qa_preview()
    print(
        "PASS: QA preview built for isolated project "
        f"{result['project_id']} ({result['file_count']} files, {result['total_bytes']:,} bytes)"
    )
