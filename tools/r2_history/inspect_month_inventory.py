#!/usr/bin/env python3
"""Read-only inventory of the first five-year backfill month in R2."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone

from full_market_month import EXPECTED_BUCKET, make_s3_client

PREFIX = "history/2021-12/"


def main() -> int:
    client = make_s3_client()
    paginator = client.get_paginator("list_objects_v2")
    keys = []
    total_bytes = 0
    for page in paginator.paginate(Bucket=EXPECTED_BUCKET, Prefix=PREFIX):
        for item in page.get("Contents", []):
            keys.append(item["Key"])
            total_bytes += int(item.get("Size", 0))

    print(f"CHECKED_AT={datetime.now(timezone.utc).isoformat()}")
    print(f"PREFIX={PREFIX}")
    print(f"OBJECTS_PRESENT={len(keys)}")
    print(f"BYTES_PRESENT={total_bytes}")

    manifest_key = PREFIX + "manifest.json"
    if manifest_key not in keys:
        print("MANIFEST_PRESENT=false")
        print("MONTH_STATUS=not_manifested_or_upload_incomplete")
        return 0

    response = client.get_object(Bucket=EXPECTED_BUCKET, Key=manifest_key)
    manifest = json.loads(response["Body"].read().decode("utf-8"))
    expected = int(manifest.get("object_count", -1))
    security_keys = [key for key in keys if key != manifest_key]
    missing = [
        item["key"] for item in manifest.get("objects", [])
        if item.get("key") not in set(security_keys)
    ]
    print("MANIFEST_PRESENT=true")
    print(f"MANIFEST_EXPECTED_SECURITY_OBJECTS={expected}")
    print(f"SECURITY_OBJECTS_PRESENT={len(security_keys)}")
    print(f"MANIFEST_TOTAL_OBJECT_BYTES={manifest.get('total_object_bytes')}")
    print(f"MANIFEST_MARKETS={json.dumps(manifest.get('markets', {}), ensure_ascii=False, sort_keys=True)}")
    print(f"MANIFEST_MISSING_OBJECTS={len(missing)}")
    print("MONTH_STATUS=" + ("complete_inventory" if expected == len(security_keys) and not missing else "manifest_present_but_inventory_incomplete"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
