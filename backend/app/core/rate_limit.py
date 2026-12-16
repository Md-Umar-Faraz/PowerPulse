"""Thread-safe, proxy-aware sliding-window rate limiter for single-worker FastAPI."""

from __future__ import annotations

import ipaddress
import math
import threading
import time
from collections import defaultdict, deque

from fastapi import Request, Response

from app.core.config import Settings
from app.core.exceptions import PowerPulseError


class RateLimitExceededError(PowerPulseError):
    status_code = 429
    code = "rate_limit_exceeded"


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


def get_trusted_client_ip(request: Request, settings: Settings) -> str:
    """Extract client IP safely, trusting proxy headers ONLY from configured trusted proxies."""
    peer_ip = request.client.host if request.client else "unknown"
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
                )

            dq.append(now)
            remaining = max(0, max_requests - len(dq))
            reset_after = max(1, int(math.ceil(dq[0] + window_seconds - now)))
            return remaining, reset_after


def apply_rate_limit_headers(
    response: Response,
    *,
    limit: int,
    remaining: int,
    reset_seconds: int,
) -> None:
    response.headers["X-RateLimit-Limit"] = str(limit)
    response.headers["X-RateLimit-Remaining"] = str(remaining)
    response.headers["X-RateLimit-Reset"] = str(reset_seconds)
