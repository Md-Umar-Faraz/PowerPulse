"""Thread-safe server-side forecast cancellation and idempotency coordinator."""

from __future__ import annotations

import re
import threading
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal

from app.core.exceptions import ConflictError, PowerPulseError

if TYPE_CHECKING:
    from app.schemas.forecast import ForecastRunResponse


_CONTROL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

ForecastExecutionState = Literal[
    "active",
    "cancel_requested",
    "completing",
    "completed",
    "cancelled",
    "failed",
]

ForecastCancelStatus = Literal[
    "accepted",
    "already_completed",
    "already_cancelled",
    "not_found",
]

_ACTIVE_STATES: frozenset[str] = frozenset({"active", "cancel_requested", "completing"})
_TERMINAL_STATES: frozenset[str] = frozenset({"completed", "cancelled", "failed"})


def is_valid_control_identifier(raw: str) -> bool:
    """Return True iff `raw` is a safe 1-64 char URL-safe identifier with no leading punctuation or '..'."""
    cleaned = raw.strip()
    return bool(cleaned and ".." not in cleaned and _CONTROL_ID_RE.match(cleaned))


def normalize_control_identifier(raw: str, *, field_name: str) -> str:
    """Validate and normalize a client-supplied request or idempotency identifier."""
    cleaned = raw.strip()
    if not is_valid_control_identifier(cleaned):
        raise PowerPulseError(
            f"Invalid {field_name} format. Expected 1-64 URL-safe characters.",
            status_code=400,
            code="invalid_request_identifier",
            details={"field": field_name},
        )
    return cleaned


@dataclass(slots=True)
class CancelResult:
    request_id: str
    status: ForecastCancelStatus
    cancelled: bool
    message: str


@dataclass(slots=True)
class ForecastExecution:
    user_id: uuid.UUID
    request_id: str
    idempotency_key: str | None
    request_fingerprint: tuple[str | None, str]
    cancel_event: threading.Event = field(default_factory=threading.Event)
    state: ForecastExecutionState = "active"
    created_at: float = field(default_factory=time.monotonic)
    updated_at: float = field(default_factory=time.monotonic)
    response: ForecastRunResponse | None = None
    run_id: uuid.UUID | None = None

    def is_cancel_requested(self) -> bool:
        """Lock-free atomic check indicating cancellation was requested for this run."""
        return self.cancel_event.is_set()


class ForecastCoordinator:
    """Coordinates active forecast cancellation, commit fencing, and short-lived idempotency.

    Thread-safety invariant:
    `self._lock` protects only fast in-memory dictionary/state transitions and is never
    held across database I/O, ML model loading, or `request.is_disconnected()` polling.
    """

    def __init__(
        self,
        *,
        terminal_ttl_seconds: float = 300.0,
        max_entries: int = 512,
        commit_settle_wait_seconds: float = 2.0,
    ) -> None:
        self._terminal_ttl_seconds = max(0.01, float(terminal_ttl_seconds))
        self._max_entries = max(16, int(max_entries))
        self._commit_settle_wait_seconds = max(0.1, float(commit_settle_wait_seconds))
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._executions: OrderedDict[tuple[uuid.UUID, str], ForecastExecution] = OrderedDict()
        self._idempotency: OrderedDict[tuple[uuid.UUID, str], ForecastExecution] = OrderedDict()

    def _prune_locked(self, now: float) -> None:
        expired_exec_keys = [
            key
            for key, entry in self._executions.items()
            if entry.state in _TERMINAL_STATES and (now - entry.updated_at) > self._terminal_ttl_seconds
        ]
        for key in expired_exec_keys:
            self._executions.pop(key, None)

        expired_idem_keys = [
            key
            for key, entry in self._idempotency.items()
            if entry.state in _TERMINAL_STATES and (now - entry.updated_at) > self._terminal_ttl_seconds
        ]
        for key in expired_idem_keys:
            self._idempotency.pop(key, None)

        # Bound memory footprint under free-tier limits by evicting oldest terminal entries first.
        if len(self._executions) > self._max_entries:
            for key, entry in list(self._executions.items()):
                if len(self._executions) <= self._max_entries:
                    break
                if entry.state in _TERMINAL_STATES:
                    self._executions.pop(key, None)

        if len(self._idempotency) > self._max_entries:
            for key, entry in list(self._idempotency.items()):
                if len(self._idempotency) <= self._max_entries:
                    break
                if entry.state in _TERMINAL_STATES:
                    self._idempotency.pop(key, None)

    def register_or_replay(
        self,
        *,
        user_id: uuid.UUID,
        request_id: str,
        idempotency_key: str | None,
        request_fingerprint: tuple[str | None, str],
    ) -> tuple[ForecastExecution | None, ForecastRunResponse | None]:
        """Register a new forecast execution or handle duplicate/idempotent replay."""
        now = time.monotonic()
        with self._lock:
            self._prune_locked(now)

            if idempotency_key is not None:
                idem_lookup = (user_id, idempotency_key)
                prior = self._idempotency.get(idem_lookup)
                if prior is not None:
                    if (
                        prior.request_fingerprint != request_fingerprint
                        and (prior.state in _ACTIVE_STATES or prior.state == "completed")
                    ):
                        raise ConflictError(
                            "Idempotency-Key cannot be reused with different forecast parameters.",
                            code="idempotency_key_conflict",
                        )
                    if prior.state in _ACTIVE_STATES:
                        raise ConflictError(
                            "A matching forecast request is already in progress.",
                            code="duplicate_request_in_progress",
                            details={"request_id": prior.request_id},
                        )
                    if prior.state == "completed" and prior.response is not None:
                        self._idempotency.move_to_end(idem_lookup)
                        return None, prior.response
                    # Prior failed or cancelled execution: allow a fresh retry under this key
                    self._idempotency.pop(idem_lookup, None)

            req_lookup = (user_id, request_id)
            existing_req = self._executions.get(req_lookup)
            if existing_req is not None:
                if existing_req.state in _ACTIVE_STATES:
                    raise ConflictError(
                        "A forecast request with this request_id is already in progress.",
                        code="duplicate_request_in_progress",
                        details={"request_id": request_id},
                    )
                if existing_req.state == "completed" and existing_req.response is not None:
                    if existing_req.request_fingerprint != request_fingerprint:
                        raise ConflictError(
                            "request_id cannot be reused with different forecast parameters.",
                            code="request_id_conflict",
                        )
                    self._executions.move_to_end(req_lookup)
                    return None, existing_req.response
                self._executions.pop(req_lookup, None)

            execution = ForecastExecution(
                user_id=user_id,
                request_id=request_id,
                idempotency_key=idempotency_key,
                request_fingerprint=request_fingerprint,
                created_at=now,
                updated_at=now,
            )
            self._executions[req_lookup] = execution
            if idempotency_key is not None:
                self._idempotency[(user_id, idempotency_key)] = execution
            self._prune_locked(now)
            return execution, None

    def begin_commit(self, execution: ForecastExecution, *, client_disconnected: bool = False) -> bool:
        """Atomically fence DB persistence against late concurrent cancellation requests.

        Returns True and transitions state to 'completing' only if the execution has not
        been cancelled or disconnected; otherwise transitions to 'cancelled' and returns False.
        """
        now = time.monotonic()
        with self._lock:
            if (
                execution.state == "cancel_requested"
                or execution.cancel_event.is_set()
                or client_disconnected
            ):
                execution.state = "cancelled"
                execution.cancel_event.set()
                execution.updated_at = now
                self._cond.notify_all()
                return False
            if execution.state != "active":
                return False
            execution.state = "completing"
            execution.updated_at = now
            return True

    def mark_completed(self, execution: ForecastExecution, response: ForecastRunResponse) -> None:
        now = time.monotonic()
        with self._lock:
            execution.state = "completed"
            execution.response = response
            execution.run_id = response.run_id
            execution.updated_at = now
            self._cond.notify_all()

    def mark_cancelled(self, execution: ForecastExecution) -> None:
        now = time.monotonic()
        with self._lock:
            if execution.state != "completed":
                execution.state = "cancelled"
                execution.cancel_event.set()
                execution.updated_at = now
            self._cond.notify_all()

    def mark_failed(self, execution: ForecastExecution) -> None:
        now = time.monotonic()
        with self._lock:
            if execution.state == "cancel_requested" or execution.cancel_event.is_set():
                execution.state = "cancelled"
                execution.cancel_event.set()
            elif execution.state in {"active", "completing"}:
                execution.state = "failed"
            execution.updated_at = now
            self._cond.notify_all()

    def request_cancel(self, *, user_id: uuid.UUID, request_id: str) -> CancelResult:
        """Request cooperative cancellation strictly for an execution owned by `user_id`."""
        now = time.monotonic()
        with self._lock:
            self._prune_locked(now)
            # Lookup is scoped strictly by (user_id, request_id) to prevent cross-user IDOR/enumeration.
            entry = self._executions.get((user_id, request_id))
            if entry is None:
                return CancelResult(
                    request_id=request_id,
                    status="not_found",
                    cancelled=False,
                    message="No active or recent forecast request matched this identifier.",
                )

            if entry.state == "completing":
                self._cond.wait_for(
                    lambda: entry.state != "completing",
                    timeout=self._commit_settle_wait_seconds,
                )
                now = time.monotonic()

            if entry.state == "active":
                entry.state = "cancel_requested"
                entry.cancel_event.set()
                entry.updated_at = now
                self._cond.notify_all()
                return CancelResult(
                    request_id=request_id,
                    status="accepted",
                    cancelled=True,
                    message="Forecast cancellation requested.",
                )
            if entry.state == "cancel_requested":
                return CancelResult(
                    request_id=request_id,
                    status="accepted",
                    cancelled=True,
                    message="Forecast cancellation already requested.",
                )
            if entry.state == "cancelled":
                return CancelResult(
                    request_id=request_id,
                    status="already_cancelled",
                    cancelled=True,
                    message="Forecast request was already cancelled.",
                )
            if entry.state in {"completed", "completing"}:
                return CancelResult(
                    request_id=request_id,
                    status="already_completed",
                    cancelled=False,
                    message="Forecast request already completed and was persisted.",
                )
            return CancelResult(
                request_id=request_id,
                status="not_found",
                cancelled=False,
                message="Forecast request is no longer active.",
            )

    def stats(self) -> dict[str, int]:
        """Return bounded tracking counters for observability and testing."""
        with self._lock:
            active_count = sum(1 for entry in self._executions.values() if entry.state in _ACTIVE_STATES)
            return {
                "active_count": active_count,
                "tracked_executions": len(self._executions),
                "tracked_idempotency": len(self._idempotency),
            }
