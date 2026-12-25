"""Circuit breaker protecting Canvas automation from flaky or drifted frames.

Handles three failure categories required by Q1:
  1. stale_frame        - No fresh Canvas frame / WebSocket update within timeout.
  2. coordinate_drift   - Computed cell center shifted outside allowed tolerance.
  3. failed_interaction - Hover, drag, or click did not produce expected state change.

State Machine:
    CLOSED  -- (failure_count >= failure_threshold) --> OPEN
    OPEN    -- (elapsed >= recovery_timeout_s)      --> HALF_OPEN
    HALF_OPEN -- (probe succeeds)                   --> CLOSED
    HALF_OPEN -- (probe fails)                      --> OPEN
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Callable, Dict, List, Optional, TypeVar

T = TypeVar("T")


class CircuitState(str, Enum):
    CLOSED = "CLOSED"
    OPEN = "OPEN"
    HALF_OPEN = "HALF_OPEN"


class CircuitBreakerOpenError(RuntimeError):
    """Raised when an automation action is blocked because the circuit is OPEN."""


@dataclass
class FailureRecord:
    category: str
    detail: str
    timestamp: float


@dataclass
class CircuitBreaker:
    """Reusable circuit breaker for UI / Canvas / WebSocket automation steps."""

    failure_threshold: int = 3
    recovery_timeout_seconds: float = 5.0
    max_drift_px: float = 4.0
    max_stale_ms: float = 8500.0
    clock: Callable[[], float] = field(default=time.monotonic)

    state: CircuitState = field(default=CircuitState.CLOSED, init=False)
    failure_count: int = field(default=0, init=False)
    last_failure_time: Optional[float] = field(default=None, init=False)
    history: List[FailureRecord] = field(default_factory=list, init=False)

    def _maybe_transition_to_half_open(self) -> None:
        if self.state is CircuitState.OPEN and self.last_failure_time is not None:
            if (self.clock() - self.last_failure_time) >= self.recovery_timeout_seconds:
                self.state = CircuitState.HALF_OPEN

    def can_execute(self) -> bool:
        """Return True if an operation is permitted right now."""
        self._maybe_transition_to_half_open()
        return self.state is not CircuitState.OPEN

    def record_success(self) -> None:
        """Record a successful frame check or interaction."""
        self.failure_count = 0
        self.last_failure_time = None
        self.state = CircuitState.CLOSED

    def record_failure(self, category: str, detail: str) -> None:
        """Record a categorized failure and trip the breaker if threshold reached."""
        now = self.clock()
        self.failure_count += 1
        self.last_failure_time = now
        self.history.append(FailureRecord(category=category, detail=detail, timestamp=now))

        if self.state is CircuitState.HALF_OPEN or self.failure_count >= self.failure_threshold:
            self.state = CircuitState.OPEN

    def check_frame_freshness(self, frame_age_ms: float) -> bool:
        """Validate frame freshness; trip breaker if frame stays stale too long."""
        if not self.can_execute():
            raise CircuitBreakerOpenError("Circuit is OPEN: stale frame check skipped.")
        if frame_age_ms > self.max_stale_ms:
            self.record_failure(
                "stale_frame",
                f"Frame age {frame_age_ms:.1f}ms exceeded limit {self.max_stale_ms:.1f}ms.",
            )
            return False
        self.record_success()
        return True

    def check_coordinate_drift(
        self,
        expected_xy: tuple[float, float],
        actual_xy: tuple[float, float],
    ) -> bool:
        """Validate Euclidean drift between expected and measured cell coordinates."""
        if not self.can_execute():
            raise CircuitBreakerOpenError("Circuit is OPEN: coordinate check skipped.")
        dx = actual_xy[0] - expected_xy[0]
        dy = actual_xy[1] - expected_xy[1]
        distance = (dx * dx + dy * dy) ** 0.5
        if distance > self.max_drift_px:
            self.record_failure(
                "coordinate_drift",
                f"Coordinate drift {distance:.2f}px exceeded tolerance {self.max_drift_px:.2f}px.",
            )
            return False
        self.record_success()
        return True

    def call(self, fn: Callable[[], T], category: str = "failed_interaction") -> T:
        """Execute an interaction guarded by the circuit breaker."""
        if not self.can_execute():
            raise CircuitBreakerOpenError(
                f"Circuit is OPEN after {self.failure_count} failures; refusing '{category}'."
            )
        try:
            result = fn()
        except Exception as exc:
            self.record_failure(category, str(exc))
            raise
        self.record_success()
        return result

    def reset(self) -> None:
        """Manually reset the circuit breaker back to CLOSED."""
        self.state = CircuitState.CLOSED
        self.failure_count = 0
        self.last_failure_time = None

    def snapshot(self) -> Dict[str, object]:
        """Return a JSON-serializable summary of current breaker status."""
        self._maybe_transition_to_half_open()
        return {
            "state": self.state.value,
            "failure_count": self.failure_count,
            "failure_threshold": self.failure_threshold,
            "recovery_timeout_seconds": self.recovery_timeout_seconds,
            "recent_failures": [
                {"category": r.category, "detail": r.detail} for r in self.history[-5:]
            ],
        }
