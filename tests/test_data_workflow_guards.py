#!/usr/bin/env python3
"""Ensure all data-writing workflows serialize commits to the shared data tree."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = (
    "daily.yml",
    "fetch.yml",
    "probe.yml",
    "probe2.yml",
    "probe3.yml",
)


def main() -> None:
    for name in WORKFLOWS:
        path = ROOT / ".github" / "workflows" / name
        source = path.read_text(encoding="utf-8")
        assert "actions/checkout@v7" in source, f"{name}: checkout action is outdated"
        assert "concurrency:\n  group: data-update\n  cancel-in-progress: false" in source, (
            f"{name}: must share the data-update concurrency group"
        )
        assert "git pull --rebase" in source, f"{name}: must rebase before pushing data commits"
        assert source.index("git pull --rebase") < source.index("git push"), (
            f"{name}: push must follow remote synchronization"
        )
    print("PASS: all data-writing workflows serialize updates and rebase before push")


if __name__ == "__main__":
    main()
