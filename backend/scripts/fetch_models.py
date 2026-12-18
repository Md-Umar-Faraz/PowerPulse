"""Build-time model archive downloader and SHA-256 verifier for remote Docker builds."""

from __future__ import annotations

import argparse
import hashlib
import hmac
import ipaddress
import re
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urljoin, urlparse

MODEL_FAMILIES = ("GradientBoosting", "RandomForest")
ARCHIVE_PROFILES = ("full", "gb-only")
HORIZONS = tuple(range(1, 25))
SHA256_HEX_RE = re.compile(r"^[0-9a-fA-F]{64}$")

# 512 MiB ceiling: comfortably above the 268,887,419-byte ml-models-v1.tar.gz archive
# while preventing unbounded downloads from exhausting build disk space.
DEFAULT_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
DEFAULT_MAX_REDIRECTS = 5
LOCAL_TEST_HTTP_HOSTS = frozenset({"127.0.0.1", "::1", "localhost", "host.docker.internal"})
GITHUB_RELEASE_CDN_HOSTS = frozenset({
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
})
SENSITIVE_REDIRECT_HEADERS = frozenset({"authorization", "proxy-authorization", "cookie"})


def expected_filenames(profile: str = "full") -> set[str]:
    """Return the exact set of expected model and metadata filenames for a profile."""
    if profile not in ARCHIVE_PROFILES:
        raise ValueError(f"Unsupported archive profile '{profile}'. Expected one of {ARCHIVE_PROFILES}.")
    binary_families = MODEL_FAMILIES if profile == "full" else ("GradientBoosting",)
    names: set[str] = set()
    for family in MODEL_FAMILIES:
        include_binary = family in binary_families
        for horizon in HORIZONS:
            if include_binary:
                names.add(f"{family}_horizon_{horizon}h.joblib")
            names.add(f"{family}_horizon_{horizon}h_meta.json")
    return names


def redact_url(url: str) -> str:
    """Return scheme, host, and path without query parameters, fragments, or credentials."""
    parsed = urlparse(url)
    host = parsed.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme}://{host}{port}{parsed.path}"


def _is_ip_literal(host: str) -> bool:
    """Return True when host is a literal IPv4 or IPv6 address."""
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def redact_text_urls(text: str) -> str:
    """Strip query strings and fragments from any URLs embedded in diagnostic messages."""
    return re.sub(r"https?://[^\s'\"<>]+", lambda m: redact_url(m.group(0)), text)


def validate_url(
    url: str,
    *,
    allow_insecure_http: bool = False,
    require_https: bool = False,
    is_redirect: bool = False,
    initial_host: str | None = None,
) -> str:
    """Validate URL transport security, host restrictions, and absence of credentials."""
    if not url:
        raise ValueError("MODEL_ARCHIVE_URL must be provided.")

    parsed = urlparse(url)
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("MODEL_ARCHIVE_URL must not embed credentials or tokens.")
    if parsed.fragment or "#" in url:
        raise ValueError(
            f"MODEL_ARCHIVE_URL must not contain fragments ({redact_url(url)})."
        )
    if not parsed.netloc or not parsed.hostname:
        raise ValueError("MODEL_ARCHIVE_URL must include a valid host.")

    scheme = parsed.scheme.lower()
    host = parsed.hostname.lower()

    if scheme == "https":
        pass
    elif scheme == "http":
        if require_https or not allow_insecure_http:
            raise ValueError(
                f"Insecure http:// URL rejected ({redact_url(url)}): HTTPS is required."
            )
        if host not in LOCAL_TEST_HTTP_HOSTS:
            raise ValueError(
                f"Insecure http:// URL rejected ({redact_url(url)}): "
                "HTTP testing is restricted to loopback/local test hosts."
            )
    else:
        raise ValueError(f"Unsupported URL scheme '{scheme}' ({redact_url(url)}): HTTPS is required.")

    if is_redirect:
        if scheme == "https":
            if host == "localhost" or host.endswith(".localhost") or _is_ip_literal(host):
                raise ValueError(
                    f"Redirect to localhost or IP address rejected ({redact_url(url)})."
                )
            allowed_hosts = set(GITHUB_RELEASE_CDN_HOSTS)
            if initial_host:
                allowed_hosts.add(initial_host.lower())
            if host not in allowed_hosts:
                raise ValueError(
                    f"Redirect to untrusted host rejected ({redact_url(url)})."
                )
            if host in GITHUB_RELEASE_CDN_HOSTS and parsed.port not in (None, 443):
                raise ValueError(
                    f"Redirect CDN URL must use standard HTTPS port ({redact_url(url)})."
                )
        elif initial_host and host != initial_host.lower():
            raise ValueError(
                f"Redirect to untrusted host rejected ({redact_url(url)})."
            )

    if parsed.query or "?" in url:
        if not (is_redirect and scheme == "https" and host in GITHUB_RELEASE_CDN_HOSTS):
            raise ValueError(
                f"MODEL_ARCHIVE_URL must not contain query parameters ({redact_url(url)})."
            )

    return scheme


def validate_inputs(
    url: str,
    sha256: str,
    *,
    allow_insecure_http: bool = False,
) -> str:
    """Validate archive URL and expected SHA-256 before downloading."""
    if not url or not sha256:
        raise ValueError("Both MODEL_ARCHIVE_URL and MODEL_ARCHIVE_SHA256 must be provided.")
    if not SHA256_HEX_RE.match(sha256):
        raise ValueError("MODEL_ARCHIVE_SHA256 must be a valid 64-character hexadecimal SHA-256 digest.")
    return validate_url(url, allow_insecure_http=allow_insecure_http)


class SecureRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Redirect handler enforcing HTTPS, exact host allowlists, loop bounds, and header stripping."""

    def __init__(
        self,
        *,
        initial_scheme: str,
        initial_host: str | None = None,
        allow_insecure_http: bool = False,
        max_redirects: int = DEFAULT_MAX_REDIRECTS,
    ) -> None:
        self.initial_scheme = initial_scheme.lower()
        self.initial_host = initial_host.lower() if initial_host else None
        self.allow_insecure_http = allow_insecure_http
        self.max_redirects = max_redirects
        self.redirect_count = 0
        self._seen_urls: set[str] = set()

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        if self.initial_host is None:
            parsed_req_host = urlparse(req.full_url).hostname
            self.initial_host = parsed_req_host.lower() if parsed_req_host else None
        self._seen_urls.add(req.full_url)

        self.redirect_count += 1
        if self.redirect_count > self.max_redirects:
            raise urllib.error.HTTPError(
                redact_url(req.full_url),
                code,
                f"Exceeded maximum redirect limit ({self.max_redirects}).",
                headers,
                fp,
            )

        resolved_url = urljoin(req.full_url, newurl)
        # Never allow an HTTPS request to downgrade to HTTP on redirect.
        require_https = self.initial_scheme == "https" or req.type.lower() == "https"
        validate_url(
            resolved_url,
            allow_insecure_http=self.allow_insecure_http,
            require_https=require_https,
            is_redirect=True,
            initial_host=self.initial_host,
        )
        if resolved_url in self._seen_urls:
            raise urllib.error.HTTPError(
                redact_url(resolved_url),
                code,
                f"Redirect loop detected ({redact_url(resolved_url)}).",
                headers,
                fp,
            )

        new_req = super().redirect_request(req, fp, code, msg, headers, resolved_url)
        if new_req is not None:
            for hdr in list(new_req.headers):
                if hdr.lower() in SENSITIVE_REDIRECT_HEADERS:
                    new_req.headers.pop(hdr, None)
            for hdr in list(new_req.unredirected_hdrs):
                if hdr.lower() in SENSITIVE_REDIRECT_HEADERS:
                    new_req.unredirected_hdrs.pop(hdr, None)
        return new_req


def sha256_file(path: Path) -> str:
    """Return lowercase hex SHA-256 digest for a file."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().lower()


def validate_and_extract_archive(
    archive_path: Path,
    dest_dir: Path,
    *,
    profile: str = "full",
) -> int:
    """Validate tar member safety and completeness, then extract all expected artifacts."""
    expected = expected_filenames(profile)
    with tarfile.open(archive_path, mode="r:gz") as tar:
        members = tar.getmembers()
        if len(members) != len(expected):
            raise RuntimeError(
                f"Archive must contain exactly {len(expected)} members, got {len(members)}."
            )

        seen_names: set[str] = set()
        for member in members:
            if not member.isfile() or "/" in member.name or "\\" in member.name or member.name.startswith("."):
                raise RuntimeError(f"Unsafe or unexpected archive entry: {member.name}")
            if member.name in seen_names:
                raise RuntimeError(f"Duplicate archive entry: {member.name}")
            seen_names.add(member.name)

        if seen_names != expected:
            missing = sorted(expected - seen_names)
            extra = sorted(seen_names - expected)
            raise RuntimeError(f"Incomplete or unexpected archive contents: missing={missing}, extra={extra}")

        tar.extractall(path=dest_dir, filter="data")

    for name in expected:
        target = dest_dir / name
        if not target.is_file() or target.stat().st_size == 0:
            raise RuntimeError(f"Extracted artifact missing or empty: {target}")

    return len(expected)


def fetch_and_extract(
    url: str,
    expected_sha256: str,
    dest_dir: Path,
    *,
    profile: str = "full",
    allow_insecure_http: bool = False,
    max_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
    max_redirects: int = DEFAULT_MAX_REDIRECTS,
) -> int:
    """Download, verify size and SHA-256, and extract expected model artifacts into dest_dir."""
    if profile not in ARCHIVE_PROFILES:
        raise ValueError(f"Unsupported archive profile '{profile}'. Expected one of {ARCHIVE_PROFILES}.")
    if max_bytes <= 0:
        raise ValueError("max_bytes must be positive.")

    initial_scheme = validate_inputs(url, expected_sha256, allow_insecure_http=allow_insecure_http)
    initial_host = urlparse(url).hostname
    dest_dir.mkdir(parents=True, exist_ok=True)

    opener = urllib.request.build_opener(
        SecureRedirectHandler(
            initial_scheme=initial_scheme,
            initial_host=initial_host,
            allow_insecure_http=allow_insecure_http,
            max_redirects=max_redirects,
        )
    )

    with tempfile.TemporaryDirectory(prefix="powerpulse_fetch_") as tmp:
        archive_path = Path(tmp) / "ml-models.tar.gz"
        request = urllib.request.Request(url, headers={"User-Agent": "PowerPulse-DockerBuild/1.0"})
        try:
            with opener.open(request, timeout=300) as response:
                raw_content_length = response.headers.get("Content-Length")
                if raw_content_length is not None:
                    try:
                        content_length = int(raw_content_length.strip())
                    except ValueError as exc:
                        raise RuntimeError("Invalid Content-Length header.") from exc
                    if content_length < 0 or content_length > max_bytes:
                        raise RuntimeError(
                            f"Archive Content-Length ({content_length} bytes) exceeds maximum allowed ({max_bytes} bytes)."
                        )

                total_read = 0
                with archive_path.open("wb") as out:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        total_read += len(chunk)
                        if total_read > max_bytes:
                            raise RuntimeError(
                                f"Archive download exceeded maximum allowed size ({max_bytes} bytes)."
                            )
                        out.write(chunk)
        except urllib.error.HTTPError as exc:
            raise RuntimeError(
                f"Archive download failed with HTTP {exc.code} from {redact_url(url)}: {redact_text_urls(str(exc.reason))}."
            ) from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(
                f"Archive download failed from {redact_url(url)}: {redact_text_urls(str(exc.reason))}"
            ) from exc

        actual_sha256 = sha256_file(archive_path)
        if not hmac.compare_digest(actual_sha256, expected_sha256.lower()):
            raise RuntimeError(
                f"Archive SHA-256 verification failed: expected {expected_sha256.lower()}, got {actual_sha256}"
            )

        return validate_and_extract_archive(archive_path, dest_dir, profile=profile)


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch and verify ML model archive during Docker build.")
    parser.add_argument("--url", required=True)
    parser.add_argument("--sha256", required=True)
    parser.add_argument("--dest", type=Path, default=Path("/app/ml/models"))
    parser.add_argument("--profile", choices=ARCHIVE_PROFILES, default="full")
    parser.add_argument(
        "--allow-insecure-http",
        action="store_true",
        help="Permit http:// only for loopback/local test hosts during Docker build testing.",
    )
    parser.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_ARCHIVE_BYTES)
    args = parser.parse_args()

    count = fetch_and_extract(
        args.url,
        args.sha256,
        args.dest,
        profile=args.profile,
        allow_insecure_http=args.allow_insecure_http,
        max_bytes=args.max_bytes,
    )
    print(f"Verified and extracted {count} ML model artifacts into {args.dest}")


if __name__ == "__main__":
    main()
