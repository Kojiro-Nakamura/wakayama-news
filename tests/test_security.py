"""Automated security test suite for wakayama-news."""

from __future__ import annotations

import contextlib
import http.client
import json
import os
import re
import socket
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

import database  # noqa: E402
import security  # noqa: E402


class _FakeRawSocket:
    def __init__(self, peer_ip: str):
        self._peer_ip = peer_ip

    def getpeername(self):
        return (self._peer_ip, 443)


class _FakeResponse:
    def __init__(
        self,
        status_code: int = 200,
        headers=None,
        body: bytes = b"<html>ok</html>",
        encoding: str = "utf-8",
        peer_ip: str = "93.184.216.34",
    ):
        self.status_code = status_code
        self.headers = headers or {"Content-Type": "text/html; charset=utf-8"}
        self._body = body
        self.encoding = encoding
        self.closed = False
        self.raw = types.SimpleNamespace(_connection=types.SimpleNamespace(sock=_FakeRawSocket(peer_ip)))

    def iter_content(self, chunk_size: int = 16384):
        for i in range(0, len(self._body), chunk_size):
            yield self._body[i : i + chunk_size]

    def close(self):
        self.closed = True


class _FakeSession:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []
        self.trust_env = True
        self.closed = False

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        if not self.responses:
            raise AssertionError("Unexpected extra HTTP request")
        return self.responses.pop(0)

    def close(self):
        self.closed = True


def _public_addrinfo(host, port, type=0):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]


class TestSecurityModule(unittest.TestCase):
    def test_is_public_ip(self):
        blocked = [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "2002:7f00:0001::1",
            "not-an-ip",
            "",
        ]
        for ip in blocked:
            with self.subTest(ip=ip):
                self.assertFalse(security.is_public_ip(ip))

        allowed = [
            "93.184.216.34",
            "8.8.8.8",
            "2606:2800:220:1:248:1893:25c8:1946",
        ]
        for ip in allowed:
            with self.subTest(ip=ip):
                self.assertTrue(security.is_public_ip(ip))

    def test_is_safe_http_url(self):
        blocked = [
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "file:///etc/passwd",
            "ftp://example.com/file",
            "https://user:pass@example.com/",
            "https://example.com/\nX-Header: 1",
            "https://example.com/foo bar",
            "https://evil.com\\@example.com/",
            "https://example.com:8080/",
            "http://localhost/admin",
            "http://foo.localhost/",
            "http://meta.internal/",
            "http://printer.local/",
            "http://169.254.169.254/latest/meta-data/",
            "http://127.0.0.1/",
            "http://2130706433/",
            "http://0x7f000001/",
            "https://example.com/" + "a" * 2050,
            None,
            "",
        ]
        for u in blocked:
            with self.subTest(url=u):
                self.assertFalse(security.is_safe_http_url(u))

        self.assertFalse(security.is_safe_http_url("http://example.com/", allow_http=False))
        self.assertFalse(
            security.is_safe_http_url(
                "https://evil.com/",
                allow_http=False,
                allowed_hosts={"news.google.com"},
            )
        )
        self.assertTrue(security.is_safe_http_url("https://news.google.com/rss", allow_http=False, allowed_hosts={"news.google.com"}))
        self.assertTrue(security.is_safe_http_url("http://wave.pref.wakayama.lg.jp/news/kensei/"))

    def test_safe_http_get_ssrf_and_redirect_blocking(self):
        # 1. Direct private DNS blocked
        with mock.patch("socket.getaddrinfo", return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 80))]):
            sess = _FakeSession([_FakeResponse()])
            with self.assertRaises(security.SSRFBlockedError):
                security.safe_http_get("http://example.com/", session=sess)
            self.assertEqual(sess.calls, [])

        # 2. Mixed DNS (one public, one loopback) blocked
        mixed = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443)),
        ]
        with mock.patch("socket.getaddrinfo", return_value=mixed):
            sess = _FakeSession([_FakeResponse()])
            with self.assertRaises(security.SSRFBlockedError):
                security.safe_http_get("https://example.com/", session=sess)

        # 3. 302 redirect to loopback blocked
        with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
            sess = _FakeSession([_FakeResponse(status_code=302, headers={"Location": "http://127.0.0.1/secret"})])
            with self.assertRaises(security.SSRFBlockedError):
                security.safe_http_get("https://example.com/", session=sess)

        # 4. 302 redirect to disallowed host blocked when enforce_hosts_on_redirects=True
        with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
            sess = _FakeSession([_FakeResponse(status_code=302, headers={"Location": "https://evil.example/page"})])
            with self.assertRaises(security.SSRFBlockedError):
                security.safe_http_get(
                    "https://news.google.com/rss",
                    allow_http=False,
                    allowed_hosts={"news.google.com"},
                    enforce_hosts_on_redirects=True,
                    session=sess,
                )

        # 5. Exceeding max_redirects blocked
        with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
            redirects = [_FakeResponse(status_code=302, headers={"Location": f"https://example.com/{i}"}) for i in range(4)]
            sess = _FakeSession(redirects)
            with self.assertRaises(security.SSRFBlockedError):
                security.safe_http_get("https://example.com/start", max_redirects=2, session=sess)

        # 6. Content-Length over max_bytes blocked
        with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
            sess = _FakeSession([_FakeResponse(headers={"Content-Type": "text/html", "Content-Length": "999999"})])
            with self.assertRaises(security.ResponseTooLargeError):
                security.safe_http_get("https://example.com/", max_bytes=1024, session=sess)

        # 7. Streaming body over max_bytes blocked without Content-Length
        with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
            sess = _FakeSession([_FakeResponse(headers={"Content-Type": "text/html"}, body=b"A" * 2048)])
            with self.assertRaises(security.ResponseTooLargeError):
                security.safe_http_get("https://example.com/", max_bytes=1024, session=sess)

        # 8. Disallowed Content-Type blocked
        for ct in ("application/octet-stream", "image/png"):
            with self.subTest(content_type=ct):
                with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
                    sess = _FakeSession([_FakeResponse(headers={"Content-Type": ct})])
                    with self.assertRaises(security.InvalidContentTypeError):
                        security.safe_http_get(
                            "https://example.com/",
                            allowed_content_types=security.HTML_CONTENT_TYPES,
                            session=sess,
                        )

        # 9. Connected peer IP mismatch (DNS rebinding) blocked
        with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
            sess = _FakeSession([_FakeResponse(peer_ip="127.0.0.1")])
            with self.assertRaises(security.SSRFBlockedError):
                security.safe_http_get("https://example.com/", session=sess)

        # 10. Valid request enforces verify=True, allow_redirects=False, stream=True
        with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
            sess = _FakeSession([_FakeResponse(body=b"<html>ok</html>")])
            resp = security.safe_http_get("https://example.com/", session=sess)
            self.assertEqual(resp.text, "<html>ok</html>")
            _, _, kw = sess.calls[0]
            self.assertTrue(kw["verify"])
            self.assertFalse(kw["allow_redirects"])
            self.assertTrue(kw["stream"])

        # 11. Internally created requests.Session sets trust_env = False
        created = []

        class _MockRequestsSession(_FakeSession):
            def __init__(self):
                super().__init__([_FakeResponse(body=b"ok")])
                created.append(self)

        fake_requests = types.SimpleNamespace(Session=_MockRequestsSession)
        with mock.patch.dict(sys.modules, {"requests": fake_requests}):
            with mock.patch("socket.getaddrinfo", side_effect=_public_addrinfo):
                security.safe_http_get("https://example.com/")
        self.assertEqual(len(created), 1)
        self.assertFalse(created[0].trust_env)
        self.assertTrue(created[0].closed)

    def test_xml_entity_blocking(self):
        with self.assertRaises(security.SecurityError):
            security.assert_safe_xml_bytes(b'<!DOCTYPE foo [<!ENTITY xxe "boom">]><rss/>')
        with self.assertRaises(security.SecurityError):
            security.assert_safe_xml_bytes(b'<!entity lol "lol">')
        security.assert_safe_xml_bytes(b'<?xml version="1.0"?><rss><channel/></rss>')

    def test_extract_youtube_thumbnail(self):
        expected = "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg"
        self.assertEqual(security.extract_youtube_thumbnail("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), expected)
        self.assertEqual(security.extract_youtube_thumbnail("https://youtu.be/dQw4w9WgXcQ"), expected)
        self.assertEqual(security.extract_youtube_thumbnail("https://www.youtube.com/shorts/dQw4w9WgXcQ"), expected)
        self.assertEqual(security.extract_youtube_thumbnail("https://www.youtube.com/embed/dQw4w9WgXcQ"), expected)
        self.assertEqual(security.extract_youtube_thumbnail("https://evil.com/?v=dQw4w9WgXcQ"), "")
        self.assertEqual(security.extract_youtube_thumbnail("https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ"), "")
        self.assertEqual(security.extract_youtube_thumbnail("https://www.youtube.com/watch?v=short"), "")

    def test_sanitize_ai_summary_and_redact(self):
        raw = (
            "・<b>重要</b>ニュース [詳細](https://phish.example) https://evil.example/x\n"
            "- javascript:alert(1) data:text/html,hi \x00テスト" + "あ" * 120 + "\n"
            "* 3行目の要点\n"
            "・4行目は切り捨て"
        )
        out = security.sanitize_ai_summary(raw)
        self.assertIsNotNone(out)
        lines = out.splitlines()
        self.assertEqual(len(lines), 3)
        self.assertTrue(all(line.startswith("・") for line in lines))
        self.assertNotIn("<b>", out)
        self.assertNotIn("https://", out)
        self.assertNotIn("javascript:", out)
        self.assertNotIn("data:", out)
        self.assertNotIn("\x00", out)
        self.assertTrue(lines[1].endswith("…"))
        self.assertEqual(security.redact_secret("err key=SUPERSECRETKEY123", "SUPERSECRETKEY123"), "err key=[REDACTED]")

    def test_date_and_path_helpers(self):
        self.assertTrue(security.is_valid_date_str("2026-12-19"))
        for bad in ("2026-02-30", "../etc/passwd", "2026-1-1", "2026-12-19.json", None):
            self.assertFalse(security.is_valid_date_str(bad))

        with tempfile.TemporaryDirectory() as tmp:
            ok = security.safe_join_under(tmp, "2026-12-19.json")
            self.assertTrue(ok.startswith(os.path.realpath(tmp)))
            for bad in ("../foo.json", "a/b.json", "a\\b.json", "foo\x00.json", "..", "."):
                with self.assertRaises(security.SecurityError):
                    security.safe_join_under(tmp, bad)


class TestDatabaseHardening(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._orig_dir = database.DB_DIR
        self._orig_db = database.DB_PATH
        self._orig_secrets = database.SECRETS_PATH
        database.DB_DIR = self._tmp.name
        database.DB_PATH = os.path.join(self._tmp.name, "test.db")
        database.SECRETS_PATH = os.path.join(self._tmp.name, ".secrets.json")
        database.init_db()

    def tearDown(self):
        database.DB_DIR = self._orig_dir
        database.DB_PATH = self._orig_db
        database.SECRETS_PATH = self._orig_secrets
        self._tmp.cleanup()

    def test_secret_stored_outside_sqlite_and_legacy_purged(self):
        # Plant a legacy key inside SQLite
        with contextlib.closing(sqlite3.connect(database.DB_PATH)) as conn:
            conn.execute("INSERT INTO app_settings (key, value) VALUES (?, ?)", ("gemini_api_key", "LEGACYKEY9999"))
            conn.commit()

        database.set_setting("gemini_api_key", "NEWSECRETKEY1234")
        self.assertEqual(database.get_setting("gemini_api_key"), "NEWSECRETKEY1234")
        self.assertTrue(os.path.exists(database.SECRETS_PATH))
        if os.name == "posix":
            mode = stat.S_IMODE(os.stat(database.SECRETS_PATH).st_mode)
            self.assertEqual(mode, 0o600)

        with contextlib.closing(sqlite3.connect(database.DB_PATH)) as conn:
            row = conn.execute("SELECT value FROM app_settings WHERE key = 'gemini_api_key'").fetchone()
            self.assertIsNone(row)

    def test_insert_validation_and_like_escaping(self):
        self.assertFalse(database.insert_article("bad-date", "t", "https://example.com/1"))
        self.assertFalse(database.insert_article("2026-12-19", "t", "javascript:alert(1)"))
        self.assertTrue(
            database.insert_article(
                "2026-12-19",
                "進捗100%_テスト\\記事",
                "https://example.com/1",
                google_url="javascript:alert(2)",
                summary="要約",
                category="地域・一般",
            )
        )
        self.assertTrue(
            database.insert_article(
                "2026-12-19",
                "進捗1000Xテスト記事",
                "https://example.com/2",
                summary="別の要約",
                category="地域・一般",
            )
        )
        rows = database.get_articles_by_date("2026-12-19")
        by_url = {r["url"]: r for r in rows}
        self.assertEqual(by_url["https://example.com/1"]["google_url"], "")

        # Unescaped '%' or '_' would match both rows; escaped matches only the literal row
        matched = database.search_articles("100%_")
        self.assertEqual(len(matched), 1)
        self.assertEqual(matched[0]["url"], "https://example.com/1")
        matched_date = database.get_articles_by_date("2026-12-19", search_query="100%_テスト\\")
        self.assertEqual(len(matched_date), 1)


class TestFastAPISecurity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["DISABLE_PERIODIC_COLLECTOR"] = "1"
        cls._tmp = tempfile.TemporaryDirectory()
        cls._orig_dir = database.DB_DIR
        cls._orig_db = database.DB_PATH
        cls._orig_secrets = database.SECRETS_PATH
        database.DB_DIR = cls._tmp.name
        database.DB_PATH = os.path.join(cls._tmp.name, "api_test.db")
        database.SECRETS_PATH = os.path.join(cls._tmp.name, ".secrets.json")
        database.init_db()

        # Stub collector if optional scraping deps (requests/bs4/feedparser) are absent
        cls._collector_stubbed = False
        if "collector" not in sys.modules:
            fake_collector = types.ModuleType("collector")
            fake_collector.collect_news = lambda max_items=25: {"status": "success", "new_articles": 0, "total_checked": 0}
            sys.modules["collector"] = fake_collector
            cls._collector_stubbed = True

        import main as app_main
        import uvicorn

        app_main._last_collect_monotonic = 0.0
        app_main.collector.collect_news = lambda max_items=25: {"status": "success", "new_articles": 0, "total_checked": 0}
        cls.app_main = app_main

        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        cls.port = sock.getsockname()[1]
        sock.close()

        config = uvicorn.Config(app_main.app, host="127.0.0.1", port=cls.port, log_level="error")
        cls.server = uvicorn.Server(config)
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()

        deadline = time.time() + 10
        while not cls.server.started and time.time() < deadline:
            time.sleep(0.05)
        if not cls.server.started:
            raise RuntimeError("uvicorn test server did not start")

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True
        cls.thread.join(timeout=5)
        if cls._collector_stubbed:
            sys.modules.pop("collector", None)
        database.DB_DIR = cls._orig_dir
        database.DB_PATH = cls._orig_db
        database.SECRETS_PATH = cls._orig_secrets
        cls._tmp.cleanup()

    def _req(self, method: str, path: str, *, headers=None, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, {k.lower(): v for k, v in resp.getheaders()}, data
        finally:
            conn.close()

    def test_security_headers_and_docs_disabled(self):
        status, headers, _ = self._req("GET", "/")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(headers.get("x-frame-options"), "DENY")
        self.assertEqual(headers.get("referrer-policy"), "strict-origin-when-cross-origin")
        self.assertEqual(headers.get("cross-origin-resource-policy"), "same-origin")
        self.assertIn("frame-ancestors 'none'", headers.get("content-security-policy", ""))
        self.assertIn("permissions-policy", headers)

        status, headers, _ = self._req("GET", "/api/stats")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("cache-control"), "no-store")

        for doc_path in ("/docs", "/redoc", "/openapi.json"):
            st, _, _ = self._req("GET", doc_path)
            self.assertEqual(st, 404, f"{doc_path} should be disabled")

    def test_dns_rebinding_and_csrf_blocked(self):
        st, _, _ = self._req("GET", "/api/stats", headers={"Host": f"evil.example:{self.port}"})
        self.assertEqual(st, 400)

        payload = json.dumps({"gemini_api_key": "SHOULDNOTSAVE1234"}).encode()
        st, _, _ = self._req(
            "POST",
            "/api/settings",
            headers={"Content-Type": "application/json", "Origin": "https://evil.example"},
            body=payload,
        )
        self.assertEqual(st, 403)

        st, _, _ = self._req(
            "POST",
            "/api/collect",
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(st, 403)

        st, _, _ = self._req(
            "POST",
            "/api/settings",
            headers={"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site"},
            body=payload,
        )
        self.assertEqual(st, 403)

        st, _, _ = self._req(
            "POST",
            "/api/settings",
            headers={"Content-Type": "application/json", "Origin": "http://127.0.0.1:99999"},
            body=payload,
        )
        self.assertEqual(st, 403)

    def test_settings_and_no_key_leak(self):
        secret_key = "TESTSECRETKEY9876"
        payload = json.dumps({"gemini_api_key": secret_key}).encode()
        st, _, _ = self._req(
            "POST",
            "/api/settings",
            headers={"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{self.port}"},
            body=payload,
        )
        self.assertEqual(st, 200)

        st, _, body = self._req("GET", "/api/settings")
        self.assertEqual(st, 200)
        parsed = json.loads(body.decode("utf-8"))
        self.assertTrue(parsed["has_gemini_key"])
        self.assertNotIn("9876", parsed["key_hint"])
        self.assertNotIn(secret_key, body.decode("utf-8"))

        # Invalid settings values rejected
        for bad_val in ("A" * 257, "BAD KEY", "BAD\nKEY"):
            st, _, _ = self._req(
                "POST",
                "/api/settings",
                headers={"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{self.port}"},
                body=json.dumps({"gemini_api_key": bad_val}).encode(),
            )
            self.assertEqual(st, 400)

    def test_input_validation_and_collect_cooldown(self):
        self.assertEqual(self._req("GET", "/api/articles?date=2026-02-30")[0], 400)
        self.assertIn(self._req("GET", "/api/articles?date=../../etc/passwd")[0], (400, 422))
        self.assertEqual(self._req("GET", "/api/articles?category=invalid")[0], 400)
        self.assertEqual(self._req("GET", "/api/search")[0], 422)
        self.assertEqual(self._req("GET", "/api/search?q=")[0], 422)
        self.assertEqual(self._req("GET", f"/api/search?q={'a' * 101}")[0], 422)

        self.app_main._last_collect_monotonic = 0.0
        st1, _, _ = self._req("POST", "/api/collect", headers={"Origin": f"http://127.0.0.1:{self.port}"})
        st2, _, _ = self._req("POST", "/api/collect", headers={"Origin": f"http://127.0.0.1:{self.port}"})
        self.assertEqual(st1, 200)
        self.assertEqual(st2, 429)


class TestStaticAndRepoChecks(unittest.TestCase):
    def test_docs_static_sync_and_no_inline_handlers(self):
        docs_html = (REPO_ROOT / "docs" / "index.html").read_text(encoding="utf-8")
        static_html = (REPO_ROOT / "static" / "index.html").read_text(encoding="utf-8")
        docs_js = (REPO_ROOT / "docs" / "app.js").read_text(encoding="utf-8")
        static_js = (REPO_ROOT / "static" / "app.js").read_text(encoding="utf-8")

        self.assertEqual(docs_html, static_html)
        self.assertEqual(docs_js, static_js)

        for name, content in (
            ("docs/index.html", docs_html),
            ("static/index.html", static_html),
            ("docs/app.js", docs_js),
            ("static/app.js", static_js),
        ):
            self.assertNotIn("onclick=", content.lower(), f"Inline onclick found in {name}")

        # CSP meta checks
        m = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', docs_html)
        self.assertIsNotNone(m, "CSP meta tag missing")
        csp = m.group(1)
        self.assertIn("object-src 'none'", csp)
        self.assertIn("base-uri 'self'", csp)
        self.assertIn("form-action 'self'", csp)
        self.assertNotIn("frame-ancestors", csp)
        script_src = re.search(r"script-src\s+([^;]+)", csp)
        self.assertIsNotNone(script_src)
        self.assertNotIn("'unsafe-inline'", script_src.group(1))
        self.assertNotIn("'unsafe-eval'", script_src.group(1))

        # Preserve Lucide SRI hash
        self.assertIn("sha384-hJnF5AwidE18GSWTAGHv3ByzzvfNZ1Tcx5y1UUV3WkauuMCEzBJBMSwSt/PUPXnM", docs_html)

    def test_requirements_utf8_and_db_untracked(self):
        for req_name in ("requirements.txt", "requirements-ci.txt"):
            text = (REPO_ROOT / req_name).read_text(encoding="utf-8")
            self.assertIn("requests==", text)
        res = subprocess.run(
            ["git", "ls-files", "data/wakayama_news.db"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(res.stdout.strip(), "")


if __name__ == "__main__":
    unittest.main()
