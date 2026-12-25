"""HMAC-SHA512 authentication and atomic replay-protection utilities for Q2.

Uses ONLY Python standard library modules (`hmac`, `hashlib`, `datetime`,
`secrets`, `sqlite3`, `threading`, `time`, `logging`, `os`) so every core
cryptographic and concurrency guarantee can be executed and verified even
when FastAPI/pytest are not installed.

Raw-Body HMAC-SHA512 Construction (Mandatory Specification)
-----------------------------------------------------------
The signature is computed directly over the **EXACT RAW REQUEST-BODY BYTES**
received on the wire — NEVER sorted, stripped, or re-serialized JSON — bound
together with the HTTP method, request path, localized microsecond timestamp,
server-provided challenge token, salt sequence, and unique per-request nonce:

    canonical_bytes = (
        method.upper().encode("utf-8") + b"\n"
        + path.encode("utf-8") + b"\n"
        + raw_body_bytes + b"\n"
        + localized_microsecond_timestamp.encode("utf-8") + b"\n"
        + challenge_token.encode("utf-8") + b"\n"
        + salt_sequence.encode("utf-8") + b"\n"
        + nonce.encode("utf-8")
    )
    signature_hex = HMAC-SHA512(secret_key_utf8, canonical_bytes).hexdigest()

Changing even ONE whitespace character, key order, decimal format, or header
value invalidates the signature immediately under constant-time comparison.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

logger = logging.getLogger("q2.security")

# Default maximum clock skew allowed between client timestamp and server time.
DEFAULT_TIMESTAMP_WINDOW_SECONDS = 60

# Matches ISO-8601 timestamp with 6-digit microsecond fraction and timezone offset (or Z).
# Example: 2026-12-23T22:48:55.123456-08:00 or 2026-12-24T06:48:55.123456+00:00
ISO_MICROSECOND_TZ_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}(?:Z|[+-]\d{2}:\d{2})$"
)

# Module-level CSPRNG fallback used ONLY when Q2_HMAC_SECRET is unset.
# In production, load the secret from a managed secret store (Vault, KMS, env).
_RUNTIME_FALLBACK_SECRET = secrets.token_hex(32)


def get_signing_secret() -> str:
    """Return the server-side HMAC signing secret from the environment."""
    env_secret = os.environ.get("Q2_HMAC_SECRET", "").strip()
    return env_secret if env_secret else _RUNTIME_FALLBACK_SECRET


def generate_localized_timestamp(dt: Optional[datetime] = None) -> str:
    """Return a localized ISO-8601 timestamp with microsecond precision and TZ offset."""
    current = dt if dt is not None else datetime.now().astimezone()
    if current.tzinfo is None:
        current = current.astimezone()
    return current.isoformat(timespec="microseconds")


def utc_now_iso_micros() -> str:
    """Return current UTC time as an ISO-8601 string with microsecond precision."""
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def generate_challenge_token(num_bytes: int = 24) -> str:
    """Generate a cryptographically secure one-time challenge token."""
    return secrets.token_hex(num_bytes)


def generate_salt_sequence(sequence_number: int = 1, num_bytes: int = 16) -> str:
    """Generate a salt sequence string combining step index and CSPRNG entropy."""
    if sequence_number < 0:
        raise ValueError("Salt sequence number must be non-negative.")
    return f"{sequence_number}:{secrets.token_hex(num_bytes)}"


def generate_nonce(num_bytes: int = 16) -> str:
    """Generate a unique per-request nonce for replay protection."""
    return secrets.token_hex(num_bytes)


def build_canonical_bytes(
    method: str,
    path: str,
    raw_body: bytes,
    timestamp: str,
    challenge_token: str,
    salt_sequence: str,
    nonce: str,
) -> bytes:
    """Construct exact UTF-8 byte sequence signed by HMAC-SHA512.

    Preserves `raw_body` byte-for-byte without any JSON parsing or re-serialization.
    """
    if not isinstance(raw_body, (bytes, bytearray)):
        raise TypeError("raw_body must be exact bytes received on the wire.")
    return b"\n".join(
        [
            method.strip().upper().encode("utf-8"),
            path.strip().encode("utf-8"),
            bytes(raw_body),
            timestamp.strip().encode("utf-8"),
            challenge_token.strip().encode("utf-8"),
            salt_sequence.strip().encode("utf-8"),
            nonce.strip().encode("utf-8"),
        ]
    )


def compute_hmac_sha512_raw(
    secret: str,
    method: str,
    path: str,
    raw_body: bytes,
    timestamp: str,
    challenge_token: str,
    salt_sequence: str,
    nonce: str,
) -> str:
    """Compute lowercase hexadecimal HMAC-SHA512 digest over exact raw bytes."""
    if not secret:
        raise ValueError("HMAC secret must not be empty.")
    message_bytes = build_canonical_bytes(
        method=method,
        path=path,
        raw_body=raw_body,
        timestamp=timestamp,
        challenge_token=challenge_token,
        salt_sequence=salt_sequence,
        nonce=nonce,
    )
    return hmac.new(
        secret.encode("utf-8"),
        message_bytes,
        hashlib.sha512,
    ).hexdigest()


def verify_hmac_sha512_raw(
    secret: str,
    method: str,
    path: str,
    raw_body: bytes,
    timestamp: str,
    challenge_token: str,
    salt_sequence: str,
    nonce: str,
    provided_signature: str,
) -> bool:
    """Verify HMAC-SHA512 over exact raw bytes using constant-time comparison."""
    if not provided_signature or not isinstance(provided_signature, str):
        return False
    expected = compute_hmac_sha512_raw(
        secret=secret,
        method=method,
        path=path,
        raw_body=raw_body,
        timestamp=timestamp,
        challenge_token=challenge_token,
        salt_sequence=salt_sequence,
        nonce=nonce,
    )
    return hmac.compare_digest(expected.lower(), provided_signature.strip().lower())


def validate_localized_timestamp(
    timestamp_str: str,
    max_skew_seconds: int = DEFAULT_TIMESTAMP_WINDOW_SECONDS,
    now_dt: Optional[datetime] = None,
) -> Tuple[bool, str]:
    """Validate localized ISO-8601 microsecond timestamp freshness and TZ offset."""
    if not timestamp_str or not isinstance(timestamp_str, str):
        return False, "Timestamp header is missing or empty."
    trimmed = timestamp_str.strip()
    if not ISO_MICROSECOND_TZ_RE.match(trimmed):
        return (
            False,
            "Timestamp must be localized ISO-8601 with 6-digit microseconds and timezone offset.",
        )

    normalized = trimmed[:-1] + "+00:00" if trimmed.endswith("Z") else trimmed
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return False, "Timestamp could not be parsed as ISO-8601."

    if parsed.tzinfo is None:
        return False, "Timestamp must include a timezone offset."

    current = (now_dt if now_dt is not None else datetime.now(timezone.utc)).astimezone(timezone.utc)
    delta_seconds = (current - parsed.astimezone(timezone.utc)).total_seconds()
    if delta_seconds > max_skew_seconds:
        return (
            False,
            f"Timestamp expired ({delta_seconds:.3f}s old; max allowed {max_skew_seconds}s).",
        )
    if delta_seconds < -max_skew_seconds:
        return (
            False,
            f"Timestamp too far in the future ({-delta_seconds:.3f}s ahead; max allowed {max_skew_seconds}s).",
        )
    return True, "ok"


@dataclass(frozen=True)
class AtomicUpdateOutcome:
    """Result returned from the single atomic replay-checked SQLite transaction."""

    accepted: bool
    http_status: int
    reason: str
    alert_event_type: Optional[str] = None
    updated_at_iso: Optional[str] = None


@dataclass(frozen=True)
class SecurityAlert:
    """Structured security alert emitted on replay or signature violations."""

    alert_id: int
    event_type: str
    severity: str
    transaction_id: Optional[str]
    nonce: Optional[str]
    detail: str
    http_status: Optional[int]
    created_at_iso: str


class TransactionSecurityStore:
    """Thread-safe SQLite store using explicit BEGIN IMMEDIATE atomic transactions.

    All nonce checks, transaction updates, and audit logs execute atomically
    inside a single SQLite write transaction so concurrent identical PUT
    requests can NEVER both succeed.

    Production limitation: SQLite coordinates threads/processes on one host.
    Horizontally scaled API clusters should use Redis (`SET nonce 1 NX EX 300`)
    plus PostgreSQL `SELECT ... FOR UPDATE` row locking.
    """

    def __init__(self, db_path: str = ":memory:") -> None:
        self._db_path = db_path
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(
            db_path,
            timeout=5.0,
            isolation_level=None,  # Explicit BEGIN IMMEDIATE / COMMIT / ROLLBACK
            check_same_thread=False,
        )
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            if self._db_path != ":memory:":
                self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA busy_timeout=5000;")
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS transactions (
                    transaction_id TEXT PRIMARY KEY,
                    amount REAL NOT NULL,
                    currency TEXT NOT NULL,
                    recipient TEXT NOT NULL,
                    memo TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL,
                    challenge_token TEXT NOT NULL,
                    issued_at_iso TEXT NOT NULL,
                    updated_at_iso TEXT,
                    update_count INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS used_nonces (
                    nonce TEXT PRIMARY KEY,
                    transaction_id TEXT NOT NULL,
                    seen_at_iso TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS security_alerts (
                    alert_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_type TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    transaction_id TEXT,
                    nonce TEXT,
                    http_status INTEGER,
                    detail TEXT NOT NULL,
                    created_at_iso TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS request_audit_log (
                    audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    method TEXT NOT NULL,
                    path TEXT NOT NULL,
                    transaction_id TEXT,
                    nonce TEXT,
                    client_timestamp TEXT,
                    request_received_iso TEXT NOT NULL,
                    http_status INTEGER NOT NULL,
                    latency_ms REAL NOT NULL,
                    outcome TEXT NOT NULL
                );
                """
            )

    def create_transaction(
        self,
        transaction_id: str,
        amount: float,
        currency: str,
        recipient: str,
        memo: str,
        challenge_token: str,
        issued_at_iso: str,
    ) -> None:
        """Persist a newly created transaction; raises ValueError on duplicate ID."""
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                self._conn.execute(
                    """
                    INSERT INTO transactions (
                        transaction_id, amount, currency, recipient, memo,
                        status, challenge_token, issued_at_iso, update_count
                    ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, 0)
                    """,
                    (
                        transaction_id,
                        amount,
                        currency,
                        recipient,
                        memo,
                        challenge_token,
                        issued_at_iso,
                    ),
                )
                self._conn.execute("COMMIT")
            except sqlite3.IntegrityError as exc:
                self._conn.execute("ROLLBACK")
                raise ValueError(f"Duplicate transaction_id: {transaction_id}") from exc
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def get_transaction(self, transaction_id: str) -> Optional[Dict[str, Any]]:
        """Fetch a single transaction record as a plain dictionary."""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM transactions WHERE transaction_id = ?",
                (transaction_id,),
            ).fetchone()
            return dict(row) if row else None

    def atomic_consume_and_update(
        self,
        transaction_id: str,
        nonce: str,
        amount: float,
        currency: str,
        recipient: str,
        memo: str,
        status: str,
    ) -> AtomicUpdateOutcome:
        """Atomically reserve `nonce` AND transition transaction from PENDING once.

        Runs inside one `BEGIN IMMEDIATE` transaction so concurrent identical
        requests are serialized cleanly: exactly ONE commits `200 OK` and all
        duplicates roll back safely with `409 Conflict` plus a security alert.
        """
        now_iso = utc_now_iso_micros()
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                # 1. Check and insert nonce first (UNIQUE PK)
                try:
                    self._conn.execute(
                        "INSERT INTO used_nonces (nonce, transaction_id, seen_at_iso) VALUES (?, ?, ?)",
                        (nonce, transaction_id, now_iso),
                    )
                except sqlite3.IntegrityError:
                    self._conn.execute("ROLLBACK")
                    detail = "Duplicate nonce detected. Replayed PUT request rejected with HTTP 409."
                    self.log_security_alert(
                        event_type="REPLAY_DUPLICATE_NONCE",
                        severity="HIGH",
                        detail=detail,
                        transaction_id=transaction_id,
                        nonce=nonce,
                        http_status=409,
                    )
                    return AtomicUpdateOutcome(
                        accepted=False,
                        http_status=409,
                        reason="Replay detected: nonce has already been used.",
                        alert_event_type="REPLAY_DUPLICATE_NONCE",
                    )

                # 2. Guard against duplicate transaction updates even with a fresh nonce
                cur = self._conn.execute(
                    """
                    UPDATE transactions
                       SET amount = ?, currency = ?, recipient = ?, memo = ?,
                           status = ?, updated_at_iso = ?, update_count = update_count + 1
                     WHERE transaction_id = ? AND update_count = 0
                    """,
                    (amount, currency, recipient, memo, status, now_iso, transaction_id),
                )
                if cur.rowcount != 1:
                    self._conn.execute("ROLLBACK")
                    detail = (
                        "Transaction already finalized; duplicate PUT rejected with HTTP 409 "
                        "even though a fresh nonce was presented."
                    )
                    self.log_security_alert(
                        event_type="REPLAY_DUPLICATE_TRANSACTION_UPDATE",
                        severity="HIGH",
                        detail=detail,
                        transaction_id=transaction_id,
                        nonce=nonce,
                        http_status=409,
                    )
                    return AtomicUpdateOutcome(
                        accepted=False,
                        http_status=409,
                        reason="Replay detected: transaction has already been updated.",
                        alert_event_type="REPLAY_DUPLICATE_TRANSACTION_UPDATE",
                    )

                self._conn.execute("COMMIT")
                return AtomicUpdateOutcome(
                    accepted=True,
                    http_status=200,
                    reason="verified",
                    updated_at_iso=now_iso,
                )
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def log_request_audit(
        self,
        method: str,
        path: str,
        transaction_id: Optional[str],
        nonce: Optional[str],
        client_timestamp: Optional[str],
        request_received_iso: str,
        http_status: int,
        latency_ms: float,
        outcome: str,
    ) -> None:
        """Persist actual request timestamp, HTTP status code, latency, and outcome."""
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                self._conn.execute(
                    """
                    INSERT INTO request_audit_log (
                        method, path, transaction_id, nonce, client_timestamp,
                        request_received_iso, http_status, latency_ms, outcome
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        method,
                        path,
                        transaction_id,
                        nonce,
                        client_timestamp,
                        request_received_iso,
                        http_status,
                        round(latency_ms, 3),
                        outcome,
                    ),
                )
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def get_request_audit_log(self, limit: int = 100) -> List[Dict[str, Any]]:
        """Return recent request audit rows, newest first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM request_audit_log ORDER BY audit_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def log_security_alert(
        self,
        event_type: str,
        severity: str,
        detail: str,
        transaction_id: Optional[str] = None,
        nonce: Optional[str] = None,
        http_status: Optional[int] = None,
    ) -> SecurityAlert:
        """Write a structured microsecond-timestamped alert to SQLite and logs."""
        created_at_iso = utc_now_iso_micros()
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                cur = self._conn.execute(
                    """
                    INSERT INTO security_alerts (
                        event_type, severity, transaction_id, nonce, http_status, detail, created_at_iso
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (event_type, severity, transaction_id, nonce, http_status, detail, created_at_iso),
                )
                self._conn.execute("COMMIT")
                alert_id = int(cur.lastrowid)
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

        logger.warning(
            "SECURITY_ALERT id=%s ts=%s severity=%s type=%s status=%s tx=%s nonce=%s detail=%s",
            alert_id,
            created_at_iso,
            severity,
            event_type,
            http_status,
            transaction_id,
            nonce,
            detail,
        )
        return SecurityAlert(
            alert_id=alert_id,
            event_type=event_type,
            severity=severity,
            transaction_id=transaction_id,
            nonce=nonce,
            detail=detail,
            http_status=http_status,
            created_at_iso=created_at_iso,
        )

    def get_security_alerts(self, limit: int = 50) -> List[Dict[str, Any]]:
        """Return recent security alerts, newest first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM security_alerts ORDER BY alert_id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def close(self) -> None:
        with self._lock:
            self._conn.close()


def assert_replay_not_accepted(
    store: TransactionSecurityStore,
    transaction_id: str,
    nonce: str,
    http_status: int,
) -> bool:
    """Audit helper fulfilling Requirement #13.

    If a replay request unexpectedly succeeds with a 2xx response, emit a
    CRITICAL security alert immediately so automated monitors fail loudly.
    """
    if 200 <= http_status < 300:
        store.log_security_alert(
            event_type="REPLAY_ACCEPTED_CRITICAL",
            severity="CRITICAL",
            transaction_id=transaction_id,
            nonce=nonce,
            http_status=http_status,
            detail=(
                f"Duplicate PUT request was ACCEPTED with HTTP {http_status}. "
                "Immediate replay-protection investigation required."
            ),
        )
        return False
    return True
