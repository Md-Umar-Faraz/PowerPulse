"""Thread-safe, proxy-aware sliding-window rate limiter for single-worker FastAPI."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import math
import threading
import time
from collections import defaultdict, deque
from typing import Any

from fastapi import Request, Response

from app.core.config import Settings
from app.core.exceptions import PowerPulseError


class RateLimitExceededError(PowerPulseError):
    status_code = 429
    code = "rate_limit_exceeded"

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str | None = None,
        details: dict[str, Any] | None = None,
        rate_limit_headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(
            message,
            status_code=status_code,
            code=code,
            details=details,
        )
        self.rate_limit_headers: dict[str, str] = dict(rate_limit_headers or {})


_LOGIN_THROTTLE_HMAC_CONTEXT = b"powerpulse:auth:login-account-throttle:v1"


def derive_login_throttle_key(secret: str) -> bytes:
    """Derive a domain-separated 32-byte HMAC key from LOGIN_THROTTLE_SECRET."""
    return hmac.new(
        secret.encode("utf-8"),
        _LOGIN_THROTTLE_HMAC_CONTEXT,
        hashlib.sha256,
    ).digest()


def compute_login_account_bucket_key(email: str, secret: str) -> str:
    """Compute a non-reversible HMAC-SHA256 bucket key for a normalized email."""
    normalized = email.strip().lower()
    derived_key = derive_login_throttle_key(secret)
    return hmac.new(
        derived_key,
        normalized.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def _ip_in_cidrs(ip_str: str, cidrs: list[str]) -> bool:
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    for cidr in cidrs:
        try:
            if addr in ipaddress.ip_network(cidr, strict=False):
                return True
        except ValueError:
            continue
    return False


# Explicit internal proxy address ranges used by Render reverse-proxy ingress.
# Never rely on ipaddress.is_private alone (which includes loopback and link-local).
_RENDER_INTERNAL_PROXY_NETWORKS = (
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("fc00::/7"),
)


def _is_render_internal_proxy_peer(ip_str: str) -> bool:
    """Return True only for explicit internal proxy ranges, failing closed otherwise."""
    try:
        addr = ipaddress.ip_address(ip_str.strip())
    except ValueError:
        return False

    if (
        addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_unspecified
        or addr.is_reserved
    ):
        return False

    return any(addr in network for network in _RENDER_INTERNAL_PROXY_NETWORKS)


def _extract_single_cf_connecting_ip(request: Request) -> str | None:
    """Extract and strictly validate a single-IP CF-Connecting-IP header value."""
    if hasattr(request.headers, "getlist"):
        raw_values = request.headers.getlist("cf-connecting-ip")
    else:
        single = request.headers.get("cf-connecting-ip")
        raw_values = [single] if single is not None else []

    if len(raw_values) != 1:
        return None

    candidate = raw_values[0].strip()
    if (
        not candidate
        or "," in candidate
        or "%" in candidate
        or any(ch.isspace() for ch in candidate)
    ):
        return None

    try:
        addr = ipaddress.ip_address(candidate)
    except ValueError:
        return None

    if (
        addr.is_unspecified
        or addr.is_multicast
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_reserved
        or getattr(addr, "ipv4_mapped", None) is not None
    ):
        return None

    return str(addr)


def get_trusted_client_ip(request: Request, settings: Settings) -> str:
    """Extract client IP safely, trusting proxy headers ONLY from configured trusted proxies."""
    peer_ip = request.client.host if request.client else "unknown"

    if settings.TRUST_CLOUDFLARE_RENDER_IP_HEADER and _is_render_internal_proxy_peer(peer_ip):
        cf_ip = _extract_single_cf_connecting_ip(request)
        if cf_ip is not None:
            return cf_ip

    if not _ip_in_cidrs(peer_ip, settings.TRUSTED_PROXY_CIDRS):
        return peer_ip

    # Prefer X-Real-IP only if it is a valid non-proxy client IP; in two-hop setups
    # (Caddy -> Nginx -> FastAPI), Nginx sets X-Real-IP to Caddy's IP, so fall through
    # to right-to-left X-Forwarded-For inspection when X-Real-IP is a trusted proxy.
    x_real_ip = request.headers.get("x-real-ip", "").strip()
    if x_real_ip:
        try:
            ipaddress.ip_address(x_real_ip)
            if not _ip_in_cidrs(x_real_ip, settings.TRUSTED_PROXY_CIDRS):
                return x_real_ip
        except ValueError:
            pass

    # Fallback: walk X-Forwarded-For from right to left, returning first untrusted IP
    if hasattr(request.headers, "getlist"):
        xff = ",".join(request.headers.getlist("x-forwarded-for"))
    else:
        xff = request.headers.get("x-forwarded-for", "")
    if xff:
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        for candidate in reversed(parts):
            try:
                ipaddress.ip_address(candidate)
            except ValueError:
                continue
            if not _ip_in_cidrs(candidate, settings.TRUSTED_PROXY_CIDRS):
                return candidate

    return peer_ip


class SlidingWindowRateLimiter:
    """In-memory thread-safe sliding-window rate limiter with bounded cleanup."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._last_prune: float = time.monotonic()

    def reset(self) -> None:
        """Clear all recorded rate-limit buckets (used in tests)."""
        with self._lock:
            self._buckets.clear()

    def check_and_record(
        self,
        *,
        scope: str,
        key: str,
        max_requests: int,
        window_seconds: int,
    ) -> tuple[int, int]:
        """Record a request or raise RateLimitExceededError with Retry-After seconds.

        Returns (remaining, reset_after_seconds).
        """
        now = time.monotonic()
        cutoff = now - window_seconds
        bucket_key = f"{scope}:{key}"

        with self._lock:
            # Periodic stale bucket cleanup to keep memory bounded
            if now - self._last_prune > 300:
                stale_keys = [
                    k for k, dq in self._buckets.items() if not dq or dq[-1] <= now - 3600
                ]
                for k in stale_keys:
                    del self._buckets[k]
                self._last_prune = now

            dq = self._buckets[bucket_key]
            while dq and dq[0] <= cutoff:
                dq.popleft()

            if len(dq) >= max_requests:
                retry_after = max(1, int(math.ceil(dq[0] + window_seconds - now)))
                raise RateLimitExceededError(
                    f"Rate limit exceeded. Please retry after {retry_after} second(s).",
                    details={"retry_after_seconds": retry_after, "scope": scope},
                    rate_limit_headers=build_rate_limit_headers(
                        limit=max_requests,
                        remaining=0,
                        reset_seconds=retry_after,
                    ),
                )

            dq.append(now)
            remaining = max(0, max_requests - len(dq))
            reset_after = max(1, int(math.ceil(dq[0] + window_seconds - now)))
            return remaining, reset_after


RATE_LIMIT_HEADER_NAMES: tuple[str, str, str] = (
    "X-RateLimit-Limit",
    "X-RateLimit-Remaining",
    "X-RateLimit-Reset",
)


def build_rate_limit_headers(
    *,
    limit: int,
    remaining: int,
    reset_seconds: int,
) -> dict[str, str]:
    """Build standard X-RateLimit-* response headers."""
    return {
        "X-RateLimit-Limit": str(limit),
        "X-RateLimit-Remaining": str(remaining),
        "X-RateLimit-Reset": str(reset_seconds),
    }


def _rate_limit_priority(
    *, limit: int, remaining: int, reset_seconds: int
) -> tuple[int, int, int]:
    """Sort key picking tighter remaining first, then longer active reset, then lower limit."""
    return (remaining, -reset_seconds, limit)


def get_preserved_rate_limit_headers(request: Request) -> dict[str, str]:
    """Return preserved X-RateLimit-* headers recorded for this request, if any."""
    recorded = getattr(request.state, "rate_limit_headers", None)
    if not isinstance(recorded, dict):
        return {}
    return {
        name: str(recorded[name])
        for name in RATE_LIMIT_HEADER_NAMES
        if name in recorded and recorded[name] is not None
    }


def apply_rate_limit_headers(
    response: Response,
    *,
    limit: int,
    remaining: int,
    reset_seconds: int,
    request: Request | None = None,
) -> None:
    """Apply effective tighter rate-limit headers to response and request state."""
    candidate_priority = _rate_limit_priority(
        limit=limit,
        remaining=remaining,
        reset_seconds=reset_seconds,
    )
    existing_priority: tuple[int, int, int] | None = None
    existing_raw_limit = response.headers.get("X-RateLimit-Limit")
    existing_raw_remaining = response.headers.get("X-RateLimit-Remaining")
    existing_raw_reset = response.headers.get("X-RateLimit-Reset")
    if (
        existing_raw_limit is not None
        and existing_raw_remaining is not None
        and existing_raw_reset is not None
    ):
        try:
            existing_priority = _rate_limit_priority(
                limit=int(existing_raw_limit),
                remaining=int(existing_raw_remaining),
                reset_seconds=int(existing_raw_reset),
            )
        except ValueError:
            existing_priority = None

    if existing_priority is not None and existing_priority <= candidate_priority:
        if request is not None and not hasattr(request.state, "rate_limit_headers"):
            request.state.rate_limit_headers = {
                name: response.headers[name] for name in RATE_LIMIT_HEADER_NAMES
            }
        return

    headers = build_rate_limit_headers(
        limit=limit,
        remaining=remaining,
        reset_seconds=reset_seconds,
    )
    for name, value in headers.items():
        response.headers[name] = value
    if request is not None:
        request.state.rate_limit_headers = dict(headers)
