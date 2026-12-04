"""Offline security tests for the isolated R2 POC; no network or credentials."""

import hashlib
from http.client import IncompleteRead
from pathlib import Path
import re
import sys
import unittest
from urllib.error import HTTPError
from urllib.request import Request
from unittest.mock import patch


sys.path.insert(0, str(Path(__file__).resolve().parent))

import backfill_and_upload as poc


APPROVED_BASE = "https://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev"
KEYS = {
    "poc/2024-11/TWSE/2330.json",
    "poc/2024-11/TWSE/0050.json",
    "poc/2024-11/TPEx/sample_stock.json",
    "poc/2024-11/TPEx/sample_etf.json",
    "poc/delisted/TPEx/6457.json",
}


class FakeClientError(Exception):
    def __init__(self, code, status):
        super().__init__(code)
        self.response = {
            "Error": {"Code": code},
            "ResponseMetadata": {"HTTPStatusCode": status},
        }


class FakeS3Client:
    """Small in-memory S3 contract fake; it performs no external I/O."""

    def __init__(self):
        self.objects = {}
        self.put_conditions = []

    def head_object(self, Bucket, Key):
        item = self.objects.get((Bucket, Key))
        if item is None:
            raise FakeClientError("404", 404)
        return {
            "Metadata": dict(item["Metadata"]),
            "ContentType": item["ContentType"],
            "CacheControl": item["CacheControl"],
            "ETag": '"fake-etag"',
        }

    def put_object(
        self,
        Bucket,
        Key,
        Body,
        ContentType,
        CacheControl,
        Metadata,
        IfNoneMatch=None,
    ):
        self.put_conditions.append(IfNoneMatch)
        if IfNoneMatch != "*":
            raise AssertionError("conditional write header was not supplied")
        object_key = (Bucket, Key)
        if object_key in self.objects:
            raise FakeClientError("412", 412)
        self.objects[object_key] = {
            "Body": bytes(Body),
            "ContentType": ContentType,
            "CacheControl": CacheControl,
            "Metadata": dict(Metadata),
        }


class FakeHttpResponse:
    status = 200

    def __init__(self, body):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def read(self):
        return self.body


class FakeOfficialOpener:
    def __init__(self, body=b'{"status":"ok"}'):
        self.body = body
        self.calls = []

    def open(self, request, timeout):
        self.calls.append((request, timeout))
        return FakeHttpResponse(self.body)


class OfficialRedirectSecurityTests(unittest.TestCase):
    def redirect(self, start_url, target_url):
        return poc.OfficialRedirectHandler().redirect_request(
            Request(start_url), None, 302, "Found", {}, target_url
        )

    def test_allowlisted_https_official_host_downloads_with_mock(self):
        urls = (
            "https://www.twse.com.tw/exchangeReport/MI_INDEX?response=json",
            "https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?type=EW",
        )
        for url in urls:
            with self.subTest(url=url):
                opener = FakeOfficialOpener()
                with patch.object(poc, "build_opener", return_value=opener) as builder:
                    client = poc.OfficialHttp(interval=0)
                    body, fetched_at = client.get(url)

                self.assertEqual(body, b'{"status":"ok"}')
                self.assertTrue(fetched_at.endswith("Z"))
                self.assertEqual(len(opener.calls), 1)
                self.assertEqual(opener.calls[0][1], 45)
                self.assertIsInstance(
                    builder.call_args.args[0], poc.OfficialRedirectHandler
                )

    def test_incomplete_chunked_response_is_retried_from_the_start(self):
        url = "https://www.twse.com.tw/exchangeReport/MI_INDEX?response=json"
        opener = FakeOfficialOpener()
        with (
            patch.object(
                opener,
                "open",
                side_effect=[
                    IncompleteRead(b'{"partial":', 30),
                    FakeHttpResponse(b'{"status":"ok"}'),
                ],
            ) as open_mock,
            patch.object(poc, "build_opener", return_value=opener),
            patch.object(poc.time, "sleep") as sleep_mock,
        ):
            client = poc.OfficialHttp(interval=0)
            body, fetched_at = client.get(url)

        self.assertEqual(body, b'{"status":"ok"}')
        self.assertTrue(fetched_at.endswith("Z"))
        self.assertEqual(open_mock.call_count, 2)
        sleep_mock.assert_called_once_with(1)

    def test_transient_network_and_http_errors_retry_with_backoff(self):
        url = "https://www.twse.com.tw/exchangeReport/MI_INDEX?response=json"
        opener = FakeOfficialOpener()
        with (
            patch.object(
                opener,
                "open",
                side_effect=[
                    TimeoutError("read timed out"),
                    HTTPError(url, 503, "Service Unavailable", {}, None),
                    FakeHttpResponse(b'{"status":"ok"}'),
                ],
            ) as open_mock,
            patch.object(poc, "build_opener", return_value=opener),
            patch.object(poc.time, "sleep") as sleep_mock,
        ):
            client = poc.OfficialHttp(interval=0)
            body, fetched_at = client.get(url)

        self.assertEqual(body, b'{"status":"ok"}')
        self.assertTrue(fetched_at.endswith("Z"))
        self.assertEqual(open_mock.call_count, 3)
        self.assertTrue(all(call.kwargs["timeout"] == 45 for call in open_mock.call_args_list))
        self.assertEqual([call.args[0] for call in sleep_mock.call_args_list], [1, 2])

    def test_permanent_http_error_stops_and_reports_status_code(self):
        url = "https://www.twse.com.tw/exchangeReport/MI_INDEX?response=json"
        opener = FakeOfficialOpener()
        with (
            patch.object(
                opener,
                "open",
                side_effect=HTTPError(url, 403, "Forbidden", {}, None),
            ) as open_mock,
            patch.object(poc, "build_opener", return_value=opener),
            patch.object(poc.time, "sleep") as sleep_mock,
        ):
            client = poc.OfficialHttp(interval=0)
            with self.assertRaisesRegex(poc.PocError, r"HTTP 403 Forbidden"):
                client.get(url)

        self.assertEqual(open_mock.call_count, 1)
        sleep_mock.assert_not_called()

    def test_exhausted_network_retries_report_attempt_count(self):
        url = "https://www.twse.com.tw/exchangeReport/MI_INDEX?response=json"
        opener = FakeOfficialOpener()
        with (
            patch.object(
                opener,
                "open",
                side_effect=TimeoutError("read timed out"),
            ) as open_mock,
            patch.object(poc, "build_opener", return_value=opener),
            patch.object(poc.time, "sleep") as sleep_mock,
        ):
            client = poc.OfficialHttp(interval=0)
            with self.assertRaisesRegex(
                poc.PocError,
                r"failed after 6 attempts: TimeoutError",
            ):
                client.get(url)

        self.assertEqual(open_mock.call_count, 6)
        self.assertEqual(sleep_mock.call_count, 5)

    def test_tpex_notice_provenance_host_is_not_a_download_host(self):
        opener = FakeOfficialOpener()
        with patch.object(poc, "build_opener", return_value=opener):
            client = poc.OfficialHttp(interval=0)
            with self.assertRaises(poc.PocError):
                client.get(poc.TPEX_6457_NOTICE_URL)
        self.assertEqual(opener.calls, [])

    def test_redirect_to_unapproved_hostname_is_rejected(self):
        with self.assertRaises(poc.PocError):
            self.redirect(
                "https://www.twse.com.tw/source",
                "https://example.com/source",
            )

    def test_https_redirect_to_http_is_rejected(self):
        with self.assertRaises(poc.PocError):
            self.redirect(
                "https://www.twse.com.tw/source",
                "http://www.twse.com.tw/source",
            )

    def test_similar_but_unapproved_hostname_is_rejected(self):
        for hostname in (
            "www.twse.com.tw.attacker.example",
            "www-twse.com.tw",
            "www.twse.com.tw.",
        ):
            with self.subTest(hostname=hostname), self.assertRaises(poc.PocError):
                self.redirect(
                    "https://www.twse.com.tw/source",
                    f"https://{hostname}/source",
                )

    def test_url_userinfo_is_rejected_before_network_access(self):
        opener = FakeOfficialOpener()
        with patch.object(poc, "build_opener", return_value=opener):
            client = poc.OfficialHttp(interval=0)
            with self.assertRaises(poc.PocError):
                client.get("https://user:pass@www.twse.com.tw/source")
        self.assertEqual(opener.calls, [])

    def test_redirect_with_url_userinfo_is_rejected(self):
        with self.assertRaises(poc.PocError):
            self.redirect(
                "https://www.twse.com.tw/source",
                "https://user:pass@www.twse.com.tw/source",
            )

    def test_unexpected_port_is_rejected_before_network_access(self):
        opener = FakeOfficialOpener()
        with patch.object(poc, "build_opener", return_value=opener):
            client = poc.OfficialHttp(interval=0)
            with self.assertRaises(poc.PocError):
                client.get("https://www.twse.com.tw:444/source")
        self.assertEqual(opener.calls, [])

    def test_redirect_with_unexpected_port_is_rejected(self):
        with self.assertRaises(poc.PocError):
            self.redirect(
                "https://www.twse.com.tw/source",
                "https://www.twse.com.tw:444/source",
            )


class PublicUrlAllowlistTests(unittest.TestCase):
    def test_public_requests_use_explicit_application_user_agent(self):
        url = APPROVED_BASE + "/poc/2024-11/TWSE/2330.json"
        request = Request(url)
        opener = FakeOfficialOpener()
        with patch.object(poc, "build_opener", return_value=opener):
            with poc.open_public_url(request, timeout=10):
                pass
        self.assertEqual(
            opener.calls[0][0].get_header("User-agent"), poc.USER_AGENT
        )

    def test_exact_approved_https_url_passes(self):
        self.assertEqual(poc.public_base_url(APPROVED_BASE), APPROVED_BASE)
        self.assertEqual(
            poc.public_base_url(APPROVED_BASE + ":443/"), APPROVED_BASE
        )

    def test_unapproved_host_and_non_https_are_rejected(self):
        for value in (
            "https://example.com",
            "http://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev",
        ):
            with self.subTest(value=value), self.assertRaises(poc.PocError):
                poc.public_base_url(value)

    def test_credentials_query_fragment_and_unexpected_port_are_rejected(self):
        host = "pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev"
        values = (
            "https://user:password@" + host,
            "https://" + host + "?token=secret",
            "https://" + host + "#fragment",
            "https://" + host + ":444",
        )
        for value in values:
            with self.subTest(value=value), self.assertRaises(poc.PocError):
                poc.public_base_url(value)

    def test_redirect_to_same_hostname_and_same_path_is_allowed(self):
        target = APPROVED_BASE + "/poc/2024-11/TWSE/2330.json"
        request = Request(target)
        redirected = poc.R2PublicRedirectHandler().redirect_request(
            request, None, 302, "Found", {}, target
        )
        self.assertEqual(redirected.full_url, target)

    def test_redirect_to_same_hostname_but_different_path_is_rejected(self):
        request = Request(APPROVED_BASE + "/poc/2024-11/TWSE/2330.json")
        with self.assertRaises(poc.PocError):
            poc.R2PublicRedirectHandler().redirect_request(
                request,
                None,
                302,
                "Found",
                {},
                APPROVED_BASE + "/poc/2024-11/TWSE/0050.json",
            )

    def test_redirect_to_different_hostname_is_rejected(self):
        request = Request(APPROVED_BASE + "/poc/2024-11/TWSE/2330.json")
        with self.assertRaises(poc.PocError):
            poc.R2PublicRedirectHandler().redirect_request(
                request,
                None,
                302,
                "Found",
                {},
                "https://example.com/poc/2024-11/TWSE/2330.json",
            )

    def test_http_redirect_is_rejected(self):
        request = Request(APPROVED_BASE + "/poc/2024-11/TWSE/2330.json")
        with self.assertRaises(poc.PocError):
            poc.R2PublicRedirectHandler().redirect_request(
                request,
                None,
                302,
                "Found",
                {},
                "http://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev/poc/2024-11/TWSE/2330.json",
            )

    def test_redirect_path_traversal_is_rejected(self):
        request = Request(APPROVED_BASE + "/poc/2024-11/TWSE/2330.json")
        for path in (
            "/poc/../private.json",
            "/poc/%2e%2e/private.json",
            "/poc/%252e%252e/private.json",
        ):
            with self.subTest(path=path), self.assertRaises(poc.PocError):
                poc.R2PublicRedirectHandler().redirect_request(
                    request,
                    None,
                    302,
                    "Found",
                    {},
                    APPROVED_BASE + path,
                )

    def test_redirect_credentials_query_fragment_and_port_are_rejected(self):
        path = "/poc/2024-11/TWSE/2330.json"
        host = "pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev"
        request = Request(APPROVED_BASE + path)
        targets = (
            "https://user:pass@" + host + path,
            "https://" + host + path + "?download=1",
            "https://" + host + path + "#fragment",
            "https://" + host + ":444" + path,
        )
        for target in targets:
            with self.subTest(target=target), self.assertRaises(poc.PocError):
                poc.R2PublicRedirectHandler().redirect_request(
                    request, None, 302, "Found", {}, target
                )


class ObjectKeyAllowlistTests(unittest.TestCase):
    def test_exact_five_keys_pass(self):
        self.assertEqual(set(poc.validate_object_keys(KEYS)), KEYS)
        for key in KEYS:
            self.assertEqual(poc.validate_object_key(key), key)

    def test_non_allowlisted_prefix_and_traversal_are_rejected(self):
        for key in (
            "other/2024-11/TWSE/2330.json",
            "poc/../private.json",
            "poc\\2024-11\\TWSE\\2330.json",
            "poc/2024-11/TWSE/../0050.json",
            "poc/2024-11/TWSE/2330.json/extra",
        ):
            with self.subTest(key=key), self.assertRaises(poc.PocError):
                poc.validate_object_key(key)

    def test_wrong_object_count_is_rejected(self):
        with self.assertRaises(poc.PocError):
            poc.validate_object_keys(list(KEYS)[:-1])
        with self.assertRaises(poc.PocError):
            poc.validate_object_keys(list(KEYS) + [next(iter(KEYS))])

    def test_upload_function_checks_keys_before_any_credentials_or_io(self):
        valid_key = next(iter(KEYS))
        with self.assertRaises(poc.PocError):
            poc.upload_and_verify({"poc/other.json": b"{}"}, APPROVED_BASE)
        with self.assertRaises(poc.PocError):
            poc.upload_and_verify({valid_key: b"{}"}, APPROVED_BASE)

    def test_public_get_url_accepts_only_allowlisted_keys(self):
        with self.assertRaises(poc.PocError):
            poc.public_object_url(APPROVED_BASE, "poc/other.json")
        self.assertTrue(
            poc.public_object_url(
                APPROVED_BASE, "poc/2024-11/TWSE/2330.json"
            ).endswith("/poc/2024-11/TWSE/2330.json")
        )


class AccountIdValidationTests(unittest.TestCase):
    def test_exactly_32_hex_characters_are_accepted(self):
        lowercase = "0123456789abcdef" * 2
        uppercase = "ABCDEF0123456789" * 2
        self.assertEqual(poc.validate_account_id(lowercase), lowercase)
        self.assertEqual(poc.validate_account_id(uppercase), uppercase)

    def test_invalid_length_or_non_hex_account_ids_are_rejected(self):
        values = (
            "a" * 31,
            "a" * 33,
            "g" * 32,
            "a" * 16 + "-" + "a" * 15,
            " " + "a" * 32,
        )
        for value in values:
            with self.subTest(value=value), self.assertRaises(poc.PocError):
                poc.validate_account_id(value)


class CorsPolicyTests(unittest.TestCase):
    def headers(self, origin, methods="GET, HEAD"):
        return {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": methods,
        }

    def test_allowed_origins_and_get_head_pass(self):
        for origin in sorted(poc.ALLOWED_CORS_ORIGINS):
            for method in ("GET", "HEAD"):
                with self.subTest(origin=origin, method=method):
                    poc.validate_cors_preflight(
                        204, self.headers(origin), origin, method
                    )

    def test_unexpected_origin_fails(self):
        with self.assertRaises(poc.PocError):
            poc.validate_cors_preflight(
                204,
                self.headers("https://attacker.example"),
                "https://attacker.example",
                "GET",
            )
        poc.validate_disallowed_origin(
            {"Access-Control-Allow-Methods": "GET, HEAD"},
            "https://attacker.example",
        )

    def test_wildcard_origin_fails(self):
        origin = "http://localhost:5000"
        with self.assertRaises(poc.PocError):
            poc.validate_cors_preflight(
                204, self.headers("*"), origin, "GET"
            )
        with self.assertRaises(poc.PocError):
            poc.validate_disallowed_origin(
                self.headers("*"), "https://attacker.example"
            )

    def test_put_and_delete_are_rejected_independently_of_origin(self):
        for methods in ("GET, HEAD, PUT", "GET, HEAD, DELETE"):
            with self.subTest(methods=methods), self.assertRaises(poc.PocError):
                poc.validate_cors_methods({
                    "Access-Control-Allow-Origin": "*",
                    "Access-Control-Allow-Methods": methods,
                }, "GET")

    def test_put_delete_absence_is_confirmed_even_on_non_200_status(self):
        origin = "http://127.0.0.1:5000"
        headers = self.headers(origin)
        for method in ("PUT", "DELETE"):
            with self.subTest(method=method):
                poc.validate_cors_preflight(403, headers, origin, method)

    def test_only_get_head_methods_pass(self):
        origin = "http://localhost:5000"
        headers = self.headers(origin, "GET, HEAD")
        self.assertEqual(
            poc.validate_cors_methods(headers, "GET"), {"GET", "HEAD"}
        )
        for method in ("PUT", "DELETE"):
            with self.subTest(method=method):
                poc.validate_cors_preflight(200, headers, origin, method)

    def test_disallowed_method_may_be_rejected_without_allow_methods_header(self):
        origin = "http://127.0.0.1:5000"
        for method in ("PUT", "DELETE"):
            for headers in (
                {},
                {"Access-Control-Allow-Origin": origin},
                self.headers(origin, "GET, HEAD"),
            ):
                with self.subTest(method=method, headers=headers):
                    poc.validate_cors_preflight(403, headers, origin, method)

    def test_disallowed_method_may_receive_success_status_but_not_be_advertised(self):
        origin = "http://localhost:5000"
        headers = self.headers(origin, "GET, HEAD")
        for method in ("PUT", "DELETE"):
            with self.subTest(method=method):
                poc.validate_cors_preflight(204, headers, origin, method)

    def test_allowed_methods_must_be_explicitly_advertised(self):
        origin = "http://localhost:5000"
        for method in ("GET", "HEAD"):
            with self.subTest(method=method), self.assertRaises(poc.PocError):
                poc.validate_cors_preflight(
                    204, {"Access-Control-Allow-Origin": origin}, origin, method
                )

    def test_any_method_outside_get_head_is_rejected(self):
        for method_header in (
            "GET, HEAD, PUT",
            "GET, HEAD, DELETE",
            "GET, HEAD, POST",
        ):
            with self.subTest(method_header=method_header), self.assertRaises(poc.PocError):
                poc.validate_cors_methods(
                    {"Access-Control-Allow-Methods": method_header}, "GET"
                )


class ConditionalWriteTests(unittest.TestCase):
    def test_if_none_match_prevents_overwrite_and_allows_identical_retry(self):
        key = "poc/2024-11/TWSE/2330.json"
        client = FakeS3Client()
        first = b'{"price": 100}'
        first_hash = hashlib.sha256(first).hexdigest()
        self.assertTrue(
            poc.conditional_put(client, "taiwan-stock-history-poc", key, first, first_hash)
        )
        self.assertFalse(
            poc.conditional_put(client, "taiwan-stock-history-poc", key, first, first_hash)
        )
        self.assertEqual(client.objects[("taiwan-stock-history-poc", key)]["Body"], first)
        self.assertEqual(client.put_conditions, ["*", "*"])

        different = b'{"price": 101}'
        different_hash = hashlib.sha256(different).hexdigest()
        with self.assertRaises(poc.PocError):
            poc.conditional_put(
                client,
                "taiwan-stock-history-poc",
                key,
                different,
                different_hash,
            )
        self.assertEqual(client.objects[("taiwan-stock-history-poc", key)]["Body"], first)
        self.assertEqual(client.put_conditions, ["*", "*", "*"])


class WorkflowPolicyTests(unittest.TestCase):
    def test_workflow_is_manual_read_only_and_pins_actions(self):
        workflow_path = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "r2-poc.yml"
        workflow = workflow_path.read_text(encoding="utf-8")
        self.assertRegex(workflow, r"(?m)^on:\s*\r?\n\s+workflow_dispatch:")
        self.assertNotRegex(
            workflow, r"(?m)^\s*(push|schedule|pull_request):"
        )
        self.assertRegex(workflow, r"(?m)^permissions:\s*\r?\n\s+contents: read\s*$")
        action_refs = re.findall(r"(?m)^\s+uses:\s*([^\s#]+)", workflow)
        self.assertEqual(len(action_refs), 2)
        for action_ref in action_refs:
            self.assertRegex(action_ref, r"@[0-9a-f]{40}$")
        self.assertNotRegex(workflow, r"(?im)^\s*run:.*\$\{\{\s*secrets\.")
        self.assertNotRegex(workflow, r"(?i)firebase\s+deploy|github-pages")

    def test_cors_report_does_not_claim_browser_fetch_was_tested(self):
        source_path = Path(__file__).resolve().parent / "backfill_and_upload.py"
        source = source_path.read_text(encoding="utf-8")
        self.assertIn("CORS OPTIONS headers verified", source)
        self.assertIn("browser fetch was not tested", source)

    def test_readonly_verifier_never_writes_or_downloads_official_data(self):
        source_path = Path(__file__).resolve().parent / "verify_existing.py"
        source = source_path.read_text(encoding="utf-8")
        self.assertIn("get_object", source)
        self.assertIn("verify_cors", source)
        self.assertNotIn("put_object", source)
        self.assertNotIn("delete_object", source)
        self.assertNotIn("OfficialHttp", source)
        self.assertNotIn("build_poc", source)

    def test_readonly_workflow_is_manual_and_runs_only_the_verifier(self):
        workflow_path = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "r2-verify.yml"
        workflow = workflow_path.read_text(encoding="utf-8")
        self.assertRegex(workflow, r"(?m)^on:\s*$")
        self.assertRegex(workflow, r"(?m)^  push:")
        self.assertRegex(workflow, r"(?m)^  pull_request:")
        self.assertRegex(workflow, r"(?m)^  workflow_dispatch:")
        self.assertRegex(workflow, r"(?m)^permissions:\s*\r?\n\s+contents: read\s*$")
        self.assertIn("tools/r2_poc/verify_existing.py", workflow)
        self.assertNotIn("backfill_and_upload.py", workflow)
        self.assertIn("branches: [main]", workflow)
        self.assertIn("if: github.event_name != 'pull_request'", workflow)
        self.assertIn("inputs.public_base_url ||", workflow)
        action_refs = re.findall(r"(?m)^\s+uses:\s+([^\s#]+)", workflow)
        self.assertEqual(len(action_refs), 2)
        for action_ref in action_refs:
            self.assertRegex(action_ref, r"@[0-9a-f]{40}$")


if __name__ == "__main__":
    unittest.main()
