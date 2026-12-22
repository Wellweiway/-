#!/usr/bin/env python3
"""Keep Firebase browser SDK, CLI, and emulator runtimes on a tested compatible baseline."""

import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
SDK_VERSION = "13.5.1"
CLI_VERSION = "16.0.1"


def main() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    cdn_versions = re.findall(
        r"https://www\.gstatic\.com/firebasejs/([^/]+)/firebase-(?:app|auth|firestore)-compat\.js",
        html,
    )
    assert len(cdn_versions) == 3, "App must load app/auth/firestore compat bundles"
    assert set(cdn_versions) == {SDK_VERSION}, (
        "All Firebase browser compat bundles must use the same tested SDK version"
    )

    workflows = {
        "app-smoke-check.yml": {
            'node-version: "24"',
            'java-version: "25"',
            f"firebase@{SDK_VERSION}",
            f"firebase-tools@{CLI_VERSION}",
        },
        "qa-firebase-preview.yml": {
            'node-version: "24"',
            f"firebase-tools@{CLI_VERSION}",
        },
        "safe-hosting-preview.yml": {
            'node-version: "24"',
            f"firebase-tools@{CLI_VERSION}",
        },
    }
    for name, markers in workflows.items():
        source = (ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8")
        for marker in markers:
            assert marker in source, f"{name}: missing tested Firebase toolchain marker {marker}"
        assert "firebase-tools@13.29.2" not in source, (
            f"{name}: obsolete Firebase CLI version must not return"
        )
        assert 'node-version: "20"' not in source, (
            f"{name}: Firebase CLI workflow must use a supported Node runtime"
        )
    app_workflow = (ROOT / ".github" / "workflows" / "app-smoke-check.yml").read_text(encoding="utf-8")
    assert 'java-version: "21"' not in app_workflow, (
        "Firestore emulator workflow must use Java 25 or later"
    )
    assert "firebasejs/10.14.1/" not in html, "Obsolete browser SDK must not return"

    emulator_config = json.loads((ROOT / "firebase.emulator.json").read_text(encoding="utf-8"))
    assert emulator_config.get("firestore", {}).get("rules") == "firestore.rules", (
        "Firebase emulator must exercise the production Firestore rules file"
    )
    production_rules = (ROOT / "firestore.rules").read_text(encoding="utf-8")
    test_rules = (ROOT / "tests" / "firestore.emulator.rules").read_text(encoding="utf-8")
    assert test_rules == production_rules, (
        "The dormant emulator rules fixture must never be more permissive than production"
    )
    print("PASS: Firebase SDK 13.5.1, CLI 16.0.1, Node 24, Java 25 and strict rules parity")


if __name__ == "__main__":
    main()
