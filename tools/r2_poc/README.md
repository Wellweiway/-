# Isolated R2 historical-market-data POC

This tool downloads official TWSE and TPEx full-market daily data for November
2024, writes five small raw-price symbol JSON files under a new output folder,
and can optionally upload only those objects to the approved R2 test bucket.
It does not touch the application's `data/`, Firebase, browser storage, or
GitHub Pages deployment.

## Local download and conversion only

Download-only mode uses Python 3.9 or later and the standard library. The R2
workflow uses Python 3.11 for the pinned boto3 dependencies. The program refuses
to write into an output directory that already exists, including the checked-in
`tools/r2_poc/output/` directory containing the five example JSON files. Choose a
fresh directory name for each run; if the generated path already exists, choose
a new timestamp or suffix rather than deleting or reusing it.

```powershell
$pocOutput = Join-Path $env:TEMP ("taiwan-stock-r2-poc-" + [guid]::NewGuid().ToString())
if (Test-Path -LiteralPath $pocOutput) { throw "Choose a new output path: $pocOutput" }
python tools/r2_poc/backfill_and_upload.py --output "$pocOutput"
```

This passes the program's `--output` argument and selects a GUID-named path under
the Windows temporary directory. The command checks that the exact path does not
exist before running. To choose a different fresh path, generate a new GUID or
select another new folder name; do not point it at `tools/r2_poc/output/`.

The downloader uses the TWSE annual holiday API, TPEx's official annual trading
calendar, `TWSE MI_INDEX`, and TPEx `afterTrading/otc` with `type=EW`. It checks
the returned data date before transforming any quote. HTTPS downloads and every
redirect are restricted to the exact hosts `www.twse.com.tw` and
`www.tpex.org.tw`, which are the hosts used by the calendar and market-data
requests. The 6457 notice URL is provenance only and is not fetched by the
downloader. User information and nonstandard ports are rejected. Its request
interval is 0.5 seconds per official host, with bounded retries. The 6457 event
spot check uses TPEx's official notice and data for 2024-12-25, 2024-12-26, and
2025-01-02.

## Manual GitHub Actions run

The workflow is `r2-poc.yml` and has only `workflow_dispatch`. Once this new
workflow file has been reviewed and is available on the repository's default
branch, choose **Run workflow** and provide the allowlisted URL
`https://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev`. The script rejects all
other hosts, HTTP, credentials, query strings, fragments, unexpected ports,
and redirects to other hosts. A custom domain requires an explicit allowlist
change after user approval. The four R2 credentials are read only from the
existing GitHub Actions Secrets. The script checks the bucket name and uploads
only:

```text
poc/2024-11/TWSE/2330.json
poc/2024-11/TWSE/0050.json
poc/2024-11/TPEx/sample_stock.json
poc/2024-11/TPEx/sample_etf.json
poc/delisted/TPEx/6457.json
```

R2 object keys are create-once: an existing key with different content causes
the run to stop. No delete operation or bucket policy change is performed.

## Read-only verification after an upload attempt

If the upload workflow ends with a public GET or CORS error, do not rerun the
uploader immediately. A rerun downloads the official historical data again and
the new `fetched_at` timestamps can make the generated object hashes differ
from objects already stored in R2.

The separate `r2-verify.yml` workflow runs
`tools/r2_poc/verify_existing.py`. It runs automatically after changes to the
R2 POC files are merged into `main`, and can also be started manually. Pull
requests run the offline security tests only; they do not access Cloudflare
secrets. The verifier checks the five fixed object keys using S3 HEAD/GET,
validates the stored SHA-256 metadata and JSON, downloads each object through
the public URL, and then checks CORS. It does not download TWSE or TPEx source
data and does not upload, overwrite, or delete any R2 object.

For allowed GET/HEAD preflights, the verifier requires an exact GET/HEAD method
allowlist. For negative PUT/DELETE probes it accepts either a non-2xx rejection
with no CORS allow-method header or a response that advertises only GET/HEAD;
it still fails if any other method is advertised. It prints the response status,
CORS headers, and Cloudflare Ray ID to aid diagnosis.

The verifier uses an explicit application User-Agent instead of urllib's
default Python-urllib value. This does not change bucket permissions or weaken
the host/path allowlists.

## Cloudflare Dashboard CORS JSON

In the Cloudflare Dashboard, open the R2 bucket's CORS settings and paste this
JSON into its JSON editor. This is the **Cloudflare Dashboard JSON format**,
not the Wrangler CLI `rules` format:

```json
[
  {
    "AllowedOrigins": [
      "http://127.0.0.1:5000",
      "http://localhost:5000"
    ],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": [
      "ETag",
      "Content-Length",
      "Content-Encoding"
    ],
    "MaxAgeSeconds": 3600
  }
]
```

The workflow performs public HTTPS GET checks and server-side OPTIONS header
checks. OPTIONS checks are not a real browser `fetch()` test. CORS only controls
browser cross-origin access; it does not grant or revoke S3 write permissions.
The R2 S3 credentials stay in GitHub Secrets and are not sent to the browser or
written to generated files. The POC uploader has no delete operation.


## Network reliability

The official downloader retries bounded network failures, including incomplete
HTTP chunked responses. Partial response bodies are discarded; the whole
official request is repeated and only fully parsed responses are used.
