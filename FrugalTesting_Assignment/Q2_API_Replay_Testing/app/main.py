"""FastAPI server implementing raw-body HMAC-SHA512 authentication and atomic replay protection.

Endpoints
---------
- GET  /health
- POST /transactions                 -> Creates transaction, returns X-Transaction-Id
                                        header, server challenge token, and localized
                                        microsecond timestamp.
- PUT  /transactions/{tx_id}         -> Reads EXACT RAW request-body bytes BEFORE JSON
                                        parsing, verifies HMAC-SHA512 (constant-time),
                                        checks timestamp freshness, then performs an
                                        atomic BEGIN IMMEDIATE nonce+update transaction.
- GET  /transactions/{tx_id}         -> Inspect current transaction state.
- GET  /security/alerts              -> Inspect logged microsecond security alerts.
- GET  /security/audit               -> Inspect request audit trail (timestamps, codes, latency).

Run locally:
    uvicorn app.main:app --reload --port 8000
"""

from __future__ import annotations

import logging
import os
import sys
import time
import uuid
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, Header, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, ValidationError, field_validator

CURRENT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = CURRENT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from security.hmac_auth import (  # noqa: E402
    DEFAULT_TIMESTAMP_WINDOW_SECONDS,
    TransactionSecurityStore,
    generate_challenge_token,
    generate_localized_timestamp,
    get_signing_secret,
    utc_now_iso_micros,
    validate_localized_timestamp,
    verify_hmac_sha512_raw,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)

DB_PATH = os.environ.get("Q2_DB_PATH", str(PROJECT_ROOT / "transactions_demo.db"))
TIMESTAMP_WINDOW = int(
    os.environ.get("Q2_TIMESTAMP_WINDOW_SECONDS", str(DEFAULT_TIMESTAMP_WINDOW_SECONDS))
)

app = FastAPI(
    title="Q2 Cryptographic API Replay Testing Service",
    version="2.0.0",
    description=(
        "Raw-body HMAC-SHA512 request signing with localized microsecond timestamps, "
        "salt sequences, method/path/nonce binding, and atomic SQLite replay rejection."
    ),
)

store = TransactionSecurityStore(db_path=DB_PATH)


def reset_store_for_tests(db_path: str = ":memory:") -> TransactionSecurityStore:
    """Replace the global SQLite store for isolated pytest runs."""
    global store
    store.close()
    store = TransactionSecurityStore(db_path=db_path)
    return store


class CreateTransactionRequest(BaseModel):
    """Input payload for POST /transactions."""

    transaction_id: Optional[str] = Field(default=None, max_length=80)
    amount: float = Field(..., gt=0, le=1_000_000)
    currency: Literal["USD", "EUR", "INR", "GBP"] = "USD"
    recipient: str = Field(..., min_length=2, max_length=120)
    memo: str = Field(default="", max_length=240)

    @field_validator("amount")
    @classmethod
    def finite_amount(cls, value: float) -> float:
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("Amount must be a finite positive number.")
        return round(value, 2)


class UpdateTransactionRequest(BaseModel):
    """Validated payload parsed ONLY AFTER raw-body HMAC-SHA512 verification."""

    amount: float = Field(..., gt=0, le=1_000_000)
    currency: Literal["USD", "EUR", "INR", "GBP"] = "USD"
    recipient: str = Field(..., min_length=2, max_length=120)
    memo: str = Field(default="", max_length=240)
    status: Literal["AUTHORIZED", "SETTLED", "CANCELLED"] = "AUTHORIZED"

    @field_validator("amount")
    @classmethod
    def finite_amount(cls, value: float) -> float:
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("Amount must be a finite positive number.")
        return round(value, 2)


@app.get("/health")
def health_check() -> dict:
    return {
        "status": "ok",
        "timestamp_window_seconds": TIMESTAMP_WINDOW,
        "signature_mode": "raw-body-hmac-sha512",
    }


@app.post("/transactions", status_code=status.HTTP_201_CREATED)
def create_transaction(payload: CreateTransactionRequest, response: Response) -> dict:
    """Create a pending transaction and issue challenge token + localized microsecond timestamp."""
    started = time.perf_counter()
    received_iso = utc_now_iso_micros()
    tx_id = payload.transaction_id or f"tx_{uuid.uuid4().hex}"
    challenge_token = generate_challenge_token()
    localized_ts = generate_localized_timestamp()

    try:
        store.create_transaction(
            transaction_id=tx_id,
            amount=payload.amount,
            currency=payload.currency,
            recipient=payload.recipient,
            memo=payload.memo,
            challenge_token=challenge_token,
            issued_at_iso=localized_ts,
        )
    except ValueError as exc:
        store.log_security_alert(
            event_type="DUPLICATE_TRANSACTION_ID",
            severity="MEDIUM",
            transaction_id=tx_id,
            http_status=409,
            detail=str(exc),
        )
        store.log_request_audit(
            "POST",
            "/transactions",
            tx_id,
            None,
            localized_ts,
            received_iso,
            409,
            (time.perf_counter() - started) * 1000.0,
            "DUPLICATE_TRANSACTION_ID",
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Transaction ID '{tx_id}' already exists.",
        ) from exc

    response.headers["X-Transaction-Id"] = tx_id
    response.headers["X-Challenge-Token"] = challenge_token
    response.headers["X-Timestamp"] = localized_ts

    store.log_request_audit(
        "POST",
        "/transactions",
        tx_id,
        None,
        localized_ts,
        received_iso,
        201,
        (time.perf_counter() - started) * 1000.0,
        "CREATED",
    )

    return {
        "transaction_id": tx_id,
        "status": "PENDING",
        "amount": payload.amount,
        "currency": payload.currency,
        "recipient": payload.recipient,
        "memo": payload.memo,
        "challenge_token": challenge_token,
        "timestamp": localized_ts,
        "signature_format": (
            "HMAC-SHA512(METHOD\\nPATH\\nRAW_BODY_BYTES\\n"
            "LOCALIZED_ISO_MICROSECOND_TS\\nCHALLENGE_TOKEN\\nSALT_SEQUENCE\\nNONCE)"
        ),
    }


@app.put("/transactions/{tx_id}")
async def update_transaction(
    tx_id: str,
    request: Request,
    x_signature: Optional[str] = Header(default=None, alias="X-Signature"),
    x_timestamp: Optional[str] = Header(default=None, alias="X-Timestamp"),
    x_challenge_token: Optional[str] = Header(default=None, alias="X-Challenge-Token"),
    x_salt: Optional[str] = Header(default=None, alias="X-Salt"),
    x_nonce: Optional[str] = Header(default=None, alias="X-Nonce"),
) -> dict:
    """Update a transaction after verifying HMAC-SHA512 over EXACT raw request-body bytes."""
    started = time.perf_counter()
    received_iso = utc_now_iso_micros()
    req_path = request.url.path

    def _audit(code: int, outcome: str) -> None:
        store.log_request_audit(
            "PUT",
            req_path,
            tx_id,
            x_nonce,
            x_timestamp,
            received_iso,
            code,
            (time.perf_counter() - started) * 1000.0,
            outcome,
        )

    # 1. Required headers check
    missing = [
        name
        for name, value in (
            ("X-Signature", x_signature),
            ("X-Timestamp", x_timestamp),
            ("X-Challenge-Token", x_challenge_token),
            ("X-Salt", x_salt),
            ("X-Nonce", x_nonce),
        )
        if not value or not value.strip()
    ]
    if missing:
        _audit(400, "MISSING_HEADERS")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Missing required authentication header(s): {', '.join(missing)}",
        )

    # 2. Read EXACT raw request bytes BEFORE any JSON parsing or re-serialization.
    raw_body: bytes = await request.body()

    # 3. Verify transaction exists
    tx = store.get_transaction(tx_id)
    if tx is None:
        _audit(404, "TRANSACTION_NOT_FOUND")
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Transaction '{tx_id}' not found.",
        )

    # 4. Validate localized microsecond timestamp freshness
    ts_ok, ts_reason = validate_localized_timestamp(
        x_timestamp, max_skew_seconds=TIMESTAMP_WINDOW
    )
    if not ts_ok:
        store.log_security_alert(
            event_type="EXPIRED_OR_INVALID_TIMESTAMP",
            severity="HIGH",
            transaction_id=tx_id,
            nonce=x_nonce,
            http_status=401,
            detail=ts_reason,
        )
        _audit(401, "INVALID_TIMESTAMP")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=ts_reason)

    # 5. Validate server-issued challenge token
    if x_challenge_token.strip() != tx["challenge_token"]:
        store.log_security_alert(
            event_type="INVALID_CHALLENGE_TOKEN",
            severity="HIGH",
            transaction_id=tx_id,
            nonce=x_nonce,
            http_status=401,
            detail="Provided X-Challenge-Token does not match server-issued token.",
        )
        _audit(401, "INVALID_CHALLENGE_TOKEN")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid challenge token."
        )

    # 6. Constant-time HMAC-SHA512 verification over EXACT raw bytes
    if not verify_hmac_sha512_raw(
        secret=get_signing_secret(),
        method=request.method,
        path=req_path,
        raw_body=raw_body,
        timestamp=x_timestamp.strip(),
        challenge_token=x_challenge_token.strip(),
        salt_sequence=x_salt.strip(),
        nonce=x_nonce.strip(),
        provided_signature=x_signature.strip(),
    ):
        store.log_security_alert(
            event_type="INVALID_SIGNATURE",
            severity="HIGH",
            transaction_id=tx_id,
            nonce=x_nonce,
            http_status=401,
            detail="Raw-body HMAC-SHA512 signature mismatch (constant-time digest failed).",
        )
        _audit(401, "INVALID_SIGNATURE")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid HMAC-SHA512 signature.",
        )

    # 7. Parse & validate JSON body strictly AFTER raw-byte authentication passes
    try:
        payload = UpdateTransactionRequest.model_validate_json(raw_body)
    except ValidationError as exc:
        _audit(422, "INVALID_BODY_SCHEMA")
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=exc.errors(),
        ) from exc

    # 8. Single atomic SQLite transaction (BEGIN IMMEDIATE) for nonce + update
    outcome = store.atomic_consume_and_update(
        transaction_id=tx_id,
        nonce=x_nonce.strip(),
        amount=payload.amount,
        currency=payload.currency,
        recipient=payload.recipient,
        memo=payload.memo,
        status=payload.status,
    )
    if not outcome.accepted:
        _audit(outcome.http_status, outcome.alert_event_type or "REPLAY_BLOCKED")
        raise HTTPException(status_code=outcome.http_status, detail=outcome.reason)

    _audit(200, "UPDATED")
    return {
        "transaction_id": tx_id,
        "status": payload.status,
        "amount": payload.amount,
        "currency": payload.currency,
        "recipient": payload.recipient,
        "memo": payload.memo,
        "updated_at": outcome.updated_at_iso,
        "replay_protection": "verified_atomic",
    }


@app.get("/transactions/{tx_id}")
def get_transaction(tx_id: str) -> dict:
    tx = store.get_transaction(tx_id)
    if tx is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Transaction '{tx_id}' not found.",
        )
    return tx


@app.get("/security/alerts")
def list_security_alerts(limit: int = 50) -> dict:
    bounded = max(1, min(limit, 200))
    return {"alerts": store.get_security_alerts(limit=bounded)}


@app.get("/security/audit")
def list_request_audit(limit: int = 100) -> dict:
    bounded = max(1, min(limit, 500))
    return {"audit_log": store.get_request_audit_log(limit=bounded)}
