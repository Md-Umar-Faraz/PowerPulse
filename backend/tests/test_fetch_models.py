"""Focused security tests for build-time model archive fetching and extraction."""

from __future__ import annotations

import hashlib
import http.server
import io
import sys
import tarfile
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import fetch_models  # noqa: E402


def _build_valid_96_archive(dest: Path) -> str:
    """Create a minimal valid 96-file .tar.gz archive and return its SHA-256."""
    with tarfile.open(dest, "w:gz") as tar:
        for name in sorted(fetch_models.expected_filenames()):
            payload = f"artifact:{name}\n".encode("utf-8")
            info = tarfile.TarInfo(name=name)
            info.size = len(payload)
            tar.addfile(info, io.BytesIO(payload))
    return hashlib.sha256(dest.read_bytes()).hexdigest()


def test_url_scheme_and_loopback_http_policy() -> None:
    """HTTPS is accepted; arbitrary HTTP is rejected; loopback HTTP requires explicit opt-in."""
    assert fetch_models.validate_url("https://github.com/org/repo/releases/download/v1/m.tar.gz") == "https"

    with pytest.raises(ValueError, match="HTTPS is required"):
        fetch_models.validate_url("http://example.com/m.tar.gz")

    with pytest.raises(ValueError, match="HTTPS is required"):
        fetch_models.validate_url("http://127.0.0.1:8000/m.tar.gz", allow_insecure_http=False)

    assert fetch_models.validate_url("http://127.0.0.1:8000/m.tar.gz", allow_insecure_http=True) == "http"
    assert fetch_models.validate_url("http://localhost:8000/m.tar.gz", allow_insecure_http=True) == "http"

    with pytest.raises(ValueError, match="restricted to loopback"):
        fetch_models.validate_url("http://example.com/m.tar.gz", allow_insecure_http=True)

    with pytest.raises(ValueError, match="query parameters") as exc_query:
        fetch_models.validate_url("https://example.com/m.tar.gz?token=supersecret")
    assert "supersecret" not in str(exc_query.value)

    with pytest.raises(ValueError, match="fragments") as exc_frag:
        fetch_models.validate_url("https://example.com/m.tar.gz#secretfrag")
    assert "secretfrag" not in str(exc_frag.value)


def test_redirect_handler_rejects_downgrade_credentials_and_excess_hops() -> None:
    """Redirect handler blocks downgrades, credentials, query/fragments, and redirect loops."""
    handler = fetch_models.SecureRedirectHandler(initial_scheme="https", allow_insecure_http=True, max_redirects=2)
    req = urllib.request.Request("https://example.com/models.tar.gz")

    with pytest.raises(ValueError, match="HTTPS is required"):
        handler.redirect_request(req, None, 302, "Found", {}, "http://127.0.0.1/models.tar.gz")

    handler_cred = fetch_models.SecureRedirectHandler(initial_scheme="https", allow_insecure_http=False, max_redirects=5)
    with pytest.raises(ValueError, match="credentials"):
        handler_cred.redirect_request(req, None, 302, "Found", {}, "https://user:pass@example.com/m.tar.gz")

    with pytest.raises(ValueError, match="untrusted host") as exc_untrusted:
        handler_cred.redirect_request(req, None, 302, "Found", {}, "https://cdn.example.com/m.tar.gz?sig=leaked")
    assert "leaked" not in str(exc_untrusted.value)

    with pytest.raises(ValueError, match="query parameters") as exc_redir_q:
        handler_cred.redirect_request(req, None, 302, "Found", {}, "https://example.com/m.tar.gz?sig=leaked")
    assert "leaked" not in str(exc_redir_q.value)

    with pytest.raises(ValueError, match="fragments") as exc_redir_f:
        handler_cred.redirect_request(req, None, 302, "Found", {}, "https://cdn.example.com/m.tar.gz#leakedfrag")
    assert "leakedfrag" not in str(exc_redir_f.value)

    handler_hops = fetch_models.SecureRedirectHandler(
        initial_scheme="https",
        initial_host="github.com",
        allow_insecure_http=False,
        max_redirects=2,
    )
    req_gh = urllib.request.Request("https://github.com/org/repo/releases/download/v1/models.tar.gz")
    assert handler_hops.redirect_request(req_gh, None, 302, "Found", {}, "https://github.com/1.tar.gz") is not None
    assert (
        handler_hops.redirect_request(
            req_gh,
            None,
            302,
            "Found",
            {},
            "https://objects.githubusercontent.com/2.tar.gz?sig=ok",
        )
        is not None
    )
    with pytest.raises(urllib.error.HTTPError, match="Exceeded maximum redirect limit"):
        handler_hops.redirect_request(
            req_gh,
            None,
            302,
            "Found",
            {},
            "https://release-assets.githubusercontent.com/3.tar.gz?sig=ok",
        )


def test_download_size_limits_and_cleanup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Enforces Content-Length and streamed byte limits and cleans up temporary downloads."""
    payload = b"x" * 2048
    payload_sha = hashlib.sha256(payload).hexdigest()

    class _Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            if self.path == "/oversized-cl":
                self.send_response(200)
                self.send_header("Content-Length", "999999")
                self.end_headers()
                self.wfile.write(b"x")
            elif self.path == "/chunked-oversized":
                # HTTP/1.0 without Content-Length streams until connection close
                self.send_response(200)
                self.end_headers()
                self.wfile.write(payload)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    temp_root = tmp_path / "fetch_tmp"
    temp_root.mkdir()
    monkeypatch.setenv("TMPDIR", str(temp_root))
    monkeypatch.setenv("TEMP", str(temp_root))
    monkeypatch.setenv("TMP", str(temp_root))

    try:
        with pytest.raises(RuntimeError, match="Content-Length"):
            fetch_models.fetch_and_extract(
                f"http://127.0.0.1:{port}/oversized-cl",
                payload_sha,
                tmp_path / "out1",
                allow_insecure_http=True,
                max_bytes=1024,
            )
        assert list(temp_root.iterdir()) == []

        with pytest.raises(RuntimeError, match="exceeded maximum allowed size"):
            fetch_models.fetch_and_extract(
                f"http://127.0.0.1:{port}/chunked-oversized",
                payload_sha,
                tmp_path / "out2",
                allow_insecure_http=True,
                max_bytes=1024,
            )
        assert list(temp_root.iterdir()) == []
    finally:
        server.shutdown()
        server.server_close()


def test_duplicate_tar_member_rejected_and_96_valid_accepted(tmp_path: Path) -> None:
    """Rejects duplicate tar members and accepts a valid 96-file archive over loopback HTTP."""
    dup_tar = tmp_path / "dup.tar.gz"
    names = sorted(fetch_models.expected_filenames())
    with tarfile.open(dup_tar, "w:gz") as tar:
        for idx, name in enumerate(names):
            target_name = names[0] if idx == 1 else name
            info = tarfile.TarInfo(name=target_name)
            info.size = 2
            tar.addfile(info, io.BytesIO(b"ok"))

    with pytest.raises(RuntimeError, match="Duplicate archive entry"):
        fetch_models.validate_and_extract_archive(dup_tar, tmp_path / "dup_out")

    valid_tar = tmp_path / "valid.tar.gz"
    valid_sha = _build_valid_96_archive(valid_tar)

    class _ArchiveHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            data = valid_tar.read_bytes()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, format: str, *args: object) -> None:
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _ArchiveHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        dest = tmp_path / "valid_out"
        count = fetch_models.fetch_and_extract(
            f"http://127.0.0.1:{port}/ml-models-v1.tar.gz",
            valid_sha,
            dest,
            allow_insecure_http=True,
        )
        assert count == 96
        assert len(list(dest.iterdir())) == 96
    finally:
        server.shutdown()
        server.server_close()


def test_gb_only_profile_accepts_72_files_and_full_rejects_it(tmp_path: Path) -> None:
    """Verify gb-only archive requires 24 GB binaries + 48 metadata files (72 total)."""
    gb_tar = tmp_path / "ml-models-gb-v1.tar.gz"
    expected_72 = sorted(fetch_models.expected_filenames("gb-only"))
    assert len(expected_72) == 72

    with tarfile.open(gb_tar, "w:gz") as tar:
        for name in expected_72:
            info = tarfile.TarInfo(name=name)
            info.size = 4
            tar.addfile(info, io.BytesIO(b"data"))

    with pytest.raises(RuntimeError, match="expected 96|Archive must contain exactly 96"):
        fetch_models.validate_and_extract_archive(gb_tar, tmp_path / "out_full", profile="full")

    extracted = fetch_models.validate_and_extract_archive(gb_tar, tmp_path / "out_gb", profile="gb-only")
    assert extracted == 72
    assert len(list((tmp_path / "out_gb").iterdir())) == 72


def test_github_release_redirect_allowlist_and_rejection_rules(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify exact GitHub Release CDN signed redirects, rejections, header stripping, and no secret leaks."""
    gh_url = "https://github.com/Md-Umar-Faraz/PowerPulse/releases/download/v1.0.0/ml-models-gb-v1.tar.gz"
    assert fetch_models.validate_url(gh_url) == "https"

    # Initial URLs with query strings (including CDN URLs) or fragments are always rejected
    for bad_init, match_pat, leaked in (
        (f"{gh_url}?token=secretbuildarg", "query parameters", "secretbuildarg"),
        ("https://objects.githubusercontent.com/asset?X-Amz-Signature=topsecret", "query parameters", "topsecret"),
        (f"{gh_url}#fragsecret", "fragments", "fragsecret"),
    ):
        with pytest.raises(ValueError, match=match_pat) as exc_info:
            fetch_models.validate_url(bad_init)
        assert leaked not in str(exc_info.value)

    handler = fetch_models.SecureRedirectHandler(
        initial_scheme="https",
        initial_host="github.com",
        allow_insecure_http=False,
        max_redirects=5,
    )
    req = urllib.request.Request(
        gh_url,
        headers={
            "Authorization": "Bearer secret-token",
            "Proxy-Authorization": "Basic secret-proxy",
            "Cookie": "session=secret-cookie",
            "User-Agent": "PowerPulse-DockerBuild/1.0",
        },
    )

    # Valid signed redirects to exact GitHub CDN hosts strip sensitive headers
    for cdn_host in ("objects.githubusercontent.com", "release-assets.githubusercontent.com"):
        signed_url = f"https://{cdn_host}/github-production-release-asset/123?X-Amz-Signature=signedval99"
        redirected = handler.redirect_request(req, None, 302, "Found", {}, signed_url)
        assert redirected is not None
        assert redirected.full_url == signed_url
        header_keys = {k.lower() for k in redirected.headers} | {k.lower() for k in redirected.unredirected_hdrs}
        assert "authorization" not in header_keys
        assert "proxy-authorization" not in header_keys
        assert "cookie" not in header_keys

    # Reject unsafe redirects: arbitrary domains, lookalike hosts, loopback, private IPs, HTTP, creds, fragments
    unsafe_redirects = (
        ("https://evil.example.com/payload.tar.gz", "untrusted host", None),
        ("https://evil.objects.githubusercontent.com/asset?sig=leaksig1", "untrusted host", "leaksig1"),
        ("https://objects.githubusercontent.com.evil.com/asset?sig=leaksig2", "untrusted host", "leaksig2"),
        ("https://github.com/org/repo/releases/asset?query=leaksig3", "query parameters", "leaksig3"),
        ("https://localhost/asset?sig=leaksig4", "localhost or IP", "leaksig4"),
        ("https://127.0.0.1/asset", "localhost or IP", None),
        ("https://[::1]/asset", "localhost or IP", None),
        ("https://169.254.169.254/latest/meta-data", "localhost or IP", None),
        ("https://10.0.0.1/internal.tar.gz", "localhost or IP", None),
        ("http://objects.githubusercontent.com/asset?sig=leaksig5", "HTTPS is required", "leaksig5"),
        ("https://user:secretpass@objects.githubusercontent.com/asset?sig=leaksig6", "credentials", "secretpass"),
        ("https://objects.githubusercontent.com/asset?sig=leaksig7#fragsecret", "fragments", "fragsecret"),
    )
    for bad_redirect, err_pat, secret_tok in unsafe_redirects:
        h = fetch_models.SecureRedirectHandler(initial_scheme="https", initial_host="github.com")
        with pytest.raises(ValueError, match=err_pat) as exc_info:
            h.redirect_request(req, None, 302, "Found", {}, bad_redirect)
        if secret_tok:
            assert secret_tok not in str(exc_info.value)

    # Redirect loop detection
    loop_handler = fetch_models.SecureRedirectHandler(initial_scheme="https", initial_host="github.com", max_redirects=5)
    hop1_url = "https://objects.githubusercontent.com/a/1?sig=loopsecret"
    req_hop1 = loop_handler.redirect_request(req, None, 302, "Found", {}, hop1_url)
    assert req_hop1 is not None
    with pytest.raises(urllib.error.HTTPError, match="Redirect loop") as loop_exc:
        loop_handler.redirect_request(req_hop1, None, 302, "Found", {}, hop1_url)
    assert "loopsecret" not in str(loop_exc.value)

    # Mocked end-to-end fetch_and_extract following GitHub Release 302 -> signed CDN -> gb-only extract
    gb_tar = tmp_path / "mock-gb.tar.gz"
    with tarfile.open(gb_tar, "w:gz") as tar:
        for name in sorted(fetch_models.expected_filenames("gb-only")):
            payload = f"gb:{name}\n".encode("utf-8")
            info = tarfile.TarInfo(name=name)
            info.size = len(payload)
            tar.addfile(info, io.BytesIO(payload))
    gb_bytes = gb_tar.read_bytes()
    gb_sha = hashlib.sha256(gb_bytes).hexdigest()

    class _MockResponse:
        def __init__(self, payload: bytes) -> None:
            self._buf = io.BytesIO(payload)
            self.headers = {"Content-Length": str(len(payload))}

        def read(self, size: int = -1) -> bytes:
            return self._buf.read(size)

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

    seen_redirected_urls: list[str] = []

    class _MockOpener:
        def __init__(self, handler_obj: fetch_models.SecureRedirectHandler) -> None:
            self._handler = handler_obj

        def open(self, request_obj: urllib.request.Request, timeout: int = 300):
            signed_cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/42?X-Amz-Signature=supersecretsig"
            redir_req = self._handler.redirect_request(
                request_obj,
                None,
                302,
                "Found",
                {},
                signed_cdn,
            )
            assert redir_req is not None
            seen_redirected_urls.append(redir_req.full_url)
            return _MockResponse(gb_bytes)

    def _fake_build_opener(*handlers):
        return _MockOpener(handlers[0])

    monkeypatch.setattr(fetch_models.urllib.request, "build_opener", _fake_build_opener)

    extracted_dir = tmp_path / "gh_gb_extracted"
    extracted_count = fetch_models.fetch_and_extract(
        gh_url,
        gb_sha,
        extracted_dir,
        profile="gb-only",
    )
    assert extracted_count == 72
    assert len(list(extracted_dir.iterdir())) == 72
    assert len(seen_redirected_urls) == 1

    # Sensitive signed URL query must never appear in URLError messages
    class _FailingOpener:
        def open(self, request_obj: urllib.request.Request, timeout: int = 300):
            raise urllib.error.URLError(
                "failed connecting to https://objects.githubusercontent.com/asset?X-Amz-Signature=verysecret999"
            )

    monkeypatch.setattr(fetch_models.urllib.request, "build_opener", lambda *_h: _FailingOpener())
    with pytest.raises(RuntimeError, match="Archive download failed") as dl_exc:
        fetch_models.fetch_and_extract(gh_url, gb_sha, tmp_path / "fail_out", profile="gb-only")
    assert "verysecret999" not in str(dl_exc.value)
