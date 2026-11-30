#!/usr/bin/env python3
"""Read-only verification of the five existing Cloudflare R2 POC objects.

This script does not download official market data, upload, overwrite, or delete.
It checks S3 HEAD/GET, public HTTPS GET, JSON validity, hashes, metadata, and CORS.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from urllib.error import HTTPError
from urllib.request import Request

import boto3
from botocore.config import Config

import backfill_and_upload as poc


def create_s3_client():
    required = (
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_BUCKET",
    )
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        raise poc.PocError(
            "R2 verification is missing required environment variable(s): "
            + ", ".join(missing)
        )

    account_id = poc.validate_account_id(os.environ["R2_ACCOUNT_ID"])
    bucket = os.environ["R2_BUCKET"].strip()
    if bucket != poc.EXPECTED_BUCKET:
        raise poc.PocError("R2_BUCKET does not match the approved POC bucket")

    client = boto3.client(
        "s3",
        endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto",
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            retries={"max_attempts": 3, "mode": "standard"},
        ),
    )
    return client, bucket


def verify_existing_objects(public_base: str) -> None:
    base_url = poc.public_base_url(public_base)
    client, bucket = create_s3_client()
    keys = sorted(poc.ALLOWED_OBJECT_KEYS)

    for number, key in enumerate(keys, start=1):
        print(f"[{number}/5] S3 HEAD: {key}", flush=True)
        head = poc.r2_head(client, bucket, key)
        if head is None:
            raise poc.PocError(f"existing R2 object is missing: {key}")
        metadata = head.get("Metadata", {})
        expected_hash = str(metadata.get("sha256", "")).strip().lower()
        if len(expected_hash) != 64 or any(c not in "0123456789abcdef" for c in expected_hash):
            raise poc.PocError(f"R2 SHA-256 metadata is missing or invalid: {key}")
        if head.get("ContentType") != poc.CONTENT_TYPE:
            raise poc.PocError(f"R2 Content-Type mismatch: {key}")
        if head.get("CacheControl") != poc.CACHE_CONTROL:
            raise poc.PocError(f"R2 Cache-Control mismatch: {key}")

        print(f"[{number}/5] S3 GET and SHA-256: {key}", flush=True)
        try:
            object_response = client.get_object(Bucket=bucket, Key=key)
            s3_body = object_response["Body"].read()
        except Exception as error:
            raise poc.PocError(f"S3 GetObject failed for {key}: {error}") from error
        actual_hash = hashlib.sha256(s3_body).hexdigest()
        if actual_hash != expected_hash:
            raise poc.PocError(f"S3 object body does not match its SHA-256 metadata: {key}")
        try:
            parsed_s3 = json.loads(s3_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise poc.PocError(f"S3 object is not valid UTF-8 JSON: {key}") from error
        if not isinstance(parsed_s3, dict):
            raise poc.PocError(f"S3 JSON root is not an object: {key}")

        print(f"[{number}/5] Public HTTPS GET: {key}", flush=True)
        url = poc.public_object_url(base_url, key)
        request = Request(
            url,
            headers={"Accept": "application/json", "User-Agent": poc.USER_AGENT},
        )
        try:
            with poc.open_public_url(request, timeout=30) as response:
                public_body = response.read()
                content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip()
                cache_control = response.headers.get("Cache-Control")
        except HTTPError as error:
            ray_id = error.headers.get("cf-ray", "not provided") if error.headers else "not provided"
            raise poc.PocError(
                f"public GET failed for {key}: HTTP {error.code} {error.reason}; "
                f"cf-ray={ray_id}"
            ) from error

        if content_type != poc.CONTENT_TYPE:
            raise poc.PocError(f"public GET Content-Type mismatch: {key}")
        if cache_control != poc.CACHE_CONTROL:
            raise poc.PocError(f"public GET Cache-Control mismatch: {key}")
        if public_body != s3_body:
            raise poc.PocError(f"public GET body differs from S3 object: {key}")
        print(f"Verified public JSON and SHA-256: {key} ({actual_hash[:16]})", flush=True)

    print("[CORS] Checking the two approved local origins and disallowed methods", flush=True)
    try:
        first_url = poc.public_object_url(base_url, keys[0])
        poc.verify_cors(first_url)
    except Exception as error:
        raise poc.PocError(f"CORS verification failed: {error}") from error

    print("SUCCESS: all five existing R2 objects passed S3, public GET, and CORS checks.", flush=True)
    print("This verification made no object writes or deletes.", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--public-base-url",
        default=os.environ.get("R2_PUBLIC_BASE_URL", ""),
        help="the fixed allowlisted public R2 HTTPS base URL",
    )
    args = parser.parse_args()
    if not args.public_base_url:
        raise poc.PocError("R2_PUBLIC_BASE_URL is required for public GET and CORS verification")
    verify_existing_objects(args.public_base_url)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except poc.PocError as error:
        print(f"R2 read-only verification failed: {poc.redact_error(error)}", file=sys.stderr)
        raise SystemExit(1)
