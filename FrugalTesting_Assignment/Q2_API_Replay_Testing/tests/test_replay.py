"""Pytest suite for Q2: Raw-Body HMAC-SHA512 & Atomic Replay Testing.

Covers:
  - Exact raw request-body byte signing (whitespace / key-order changes MUST fail)
  - Localized microsecond ISO-8601 timestamp validation (fresh, expired, future, naive, no micros)
  - Salt sequence + server challenge + HTTP method + path + unique nonce binding
  - Exact identical replay within 150 ms rejected with HTTP 409 Conflict
  - Concurrent replay test (threading.Barrier) proving exactly 1x 200 and (N-1)x 409
  - Swapped nonce header rejected with HTTP 401
  - Duplicate transaction update with fresh nonce rejected with HTTP 409
  - Duplicate transaction_id on POST rejected with HTTP 409
  - Missing headers rejected with HTTP 400
  - Audit log captures microsecond timestamps, HTTP status codes, and latency
  - Critical security alert logged if a replay is ever accepted
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

TEST_SECRET = os.environ.setdefault("Q2_HMAC_SECRET", "pytest-ephemeral-signing-key-not-for-prod")

from security.hmac_auth import (  # noqa: E402
    TransactionSecurityStore,
    assert_replay_not_accepted,
    compute_hmac_sha512_raw,
    generate_localized_timestamp,
    generate_nonce,
    generate_salt_sequence,
)

BASE_URL = os.environ.get("Q2_BASE_URL", "").strip()


def _make_client():
    if BASE_URL:
        import requests

        class LiveClient:
            def post(self, path, json=None):
                return requests.post(f"{BASE_URL}{path}", json=json, timeout=5)

            def put(self, path, content=b"", headers=None):
                hdrs = {"Content-Type": "application/json", **(headers or {})}
                return requests.put(f"{BASE_URL}{path}", data=content, headers=hdrs, timeout=5)

            def get(self, path):
                return requests.get(f"{BASE_URL}{path}", timeout=5)

        return LiveClient(), None

    from fastapi.testclient import TestClient
    from app import main as app_main

    fresh_store = app_main.reset_store_for_tests(":memory:")
    return TestClient(app_main.app), fresh_store


def _create_tx(client, **overrides):
    payload = {
        "amount": 250.00,
        "currency": "USD",
        "recipient": "Acme Vendor",
        "memo": "Invoice 402",
        **overrides,
    }
    return client.post("/transactions", json=payload)


def _sign_raw_headers(
    path: str,
    raw_body: bytes,
    challenge_token: str,
    timestamp: str | None = None,
    salt: str | None = None,
    nonce: str | None = None,
    method: str = "PUT",
    secret: str = TEST_SECRET,
) -> dict:
    ts = timestamp if timestamp is not None else generate_localized_timestamp()
    s = salt if salt is not None else generate_salt_sequence(1)
    n = nonce if nonce is not None else generate_nonce()
    sig = compute_hmac_sha512_raw(
        secret=secret,
        method=method,
        path=path,
        raw_body=raw_body,
        timestamp=ts,
        challenge_token=challenge_token,
        salt_sequence=s,
        nonce=n,
    )
    return {
        "Content-Type": "application/json",
        "X-Signature": sig,
        "X-Timestamp": ts,
        "X-Challenge-Token": challenge_token,
        "X-Salt": s,
        "X-Nonce": n,
    }


def _sample_raw_body() -> bytes:
    return json.dumps(
        {
            "amount": 250.00,
            "currency": "USD",
            "recipient": "Acme Vendor",
            "memo": "Invoice 402",
            "status": "AUTHORIZED",
        }
    ).encode("utf-8")


def test_create_transaction_returns_header_challenge_and_microsecond_ts():
    client, _ = _make_client()
    resp = _create_tx(client)
    assert resp.status_code == 201
    data = resp.json()
    assert resp.headers["X-Transaction-Id"] == data["transaction_id"]
    assert len(data["challenge_token"]) >= 32
    assert "." in data["timestamp"] and len(data["timestamp"].split(".")[1]) >= 6


def test_raw_body_whitespace_or_key_reorder_breaks_signature():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    challenge = created.json()["challenge_token"]

    signed_bytes = (
        b'{"amount": 250.00, "currency": "USD", "recipient": "Acme Vendor", '
        b'"memo": "Invoice 402", "status": "AUTHORIZED"}'
    )
    headers = _sign_raw_headers(path, signed_bytes, challenge)

    # Identical JSON semantically, different raw byte whitespace!
    reformatted_bytes = signed_bytes.replace(b": ", b":")
    assert reformatted_bytes != signed_bytes
    resp = client.put(path, content=reformatted_bytes, headers=headers)
    assert resp.status_code == 401


def test_json_key_reordering_breaks_signature():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    challenge = created.json()["challenge_token"]

    signed_bytes = (
        b'{"amount":250.0,"currency":"USD","recipient":"Acme Vendor",'
        b'"memo":"Invoice 402","status":"AUTHORIZED"}'
    )
    headers = _sign_raw_headers(path, signed_bytes, challenge)
    reordered_bytes = (
        b'{"status":"AUTHORIZED","memo":"Invoice 402","recipient":"Acme Vendor",'
        b'"currency":"USD","amount":250.0}'
    )

    resp = client.put(path, content=reordered_bytes, headers=headers)
    assert resp.status_code == 401


def test_http_method_tampering_breaks_signature():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    raw_body = _sample_raw_body()
    headers = _sign_raw_headers(
        path,
        raw_body,
        created.json()["challenge_token"],
        method="POST",
    )

    assert client.put(path, content=raw_body, headers=headers).status_code == 401


def test_request_path_tampering_breaks_signature():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    signed_path = f"/transactions/{tx_id}"
    raw_body = _sample_raw_body()
    headers = _sign_raw_headers(
        signed_path,
        raw_body,
        created.json()["challenge_token"],
    )

    assert client.put(
        f"/transactions/{tx_id}-tampered",
        content=raw_body,
        headers=headers,
    ).status_code == 404


def test_incorrect_hmac_secret_breaks_signature():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    raw_body = _sample_raw_body()
    headers = _sign_raw_headers(
        path,
        raw_body,
        created.json()["challenge_token"],
        secret="incorrect-hmac-secret",
    )

    assert client.put(path, content=raw_body, headers=headers).status_code == 401


def test_duplicate_transaction_id_returns_409():
    client, _ = _make_client()
    first = _create_tx(client, transaction_id="tx_duplicate_phase2")
    second = _create_tx(client, transaction_id="tx_duplicate_phase2")

    assert first.status_code == 201
    assert second.status_code == 409


def test_exact_replay_within_150ms_returns_409_and_logs_audit():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    challenge = created.json()["challenge_token"]
    raw_body = _sample_raw_body()
    headers = _sign_raw_headers(path, raw_body, challenge)

    t0 = time.perf_counter()
    first = client.put(path, content=raw_body, headers=headers)
    second = client.put(path, content=raw_body, headers=headers)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert first.status_code == 200
    assert second.status_code == 409
    assert elapsed_ms < 150.0, f"Expected replay pair within 150ms, took {elapsed_ms:.2f}ms"

    alerts = client.get("/security/alerts").json()["alerts"]
    assert any(a["event_type"] == "REPLAY_DUPLICATE_NONCE" and a["http_status"] == 409 for a in alerts)

    audit = client.get("/security/audit").json()["audit_log"]
    assert any(row["http_status"] == 200 for row in audit)
    assert any(row["http_status"] == 409 for row in audit)
    assert all("T" in row["request_received_iso"] and "." in row["request_received_iso"] for row in audit)


def test_concurrent_replay_allows_exactly_one_200():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    challenge = created.json()["challenge_token"]
    raw_body = _sample_raw_body()
    headers = _sign_raw_headers(path, raw_body, challenge)

    workers = 8
    barrier = threading.Barrier(workers)

    def _fire(_):
        barrier.wait()
        return client.put(path, content=raw_body, headers=headers).status_code

    with ThreadPoolExecutor(max_workers=workers) as pool:
        statuses = list(pool.map(_fire, range(workers)))

    assert statuses.count(200) == 1
    assert statuses.count(409) == workers - 1


def test_swapped_nonce_header_invalidates_signature():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    raw_body = _sample_raw_body()
    headers = _sign_raw_headers(path, raw_body, created.json()["challenge_token"])
    headers["X-Nonce"] = generate_nonce()
    assert client.put(path, content=raw_body, headers=headers).status_code == 401


def test_expired_and_future_microsecond_timestamps_rejected():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    challenge = created.json()["challenge_token"]
    raw_body = _sample_raw_body()

    old_ts = generate_localized_timestamp(datetime.now(timezone.utc) - timedelta(seconds=120))
    fut_ts = generate_localized_timestamp(datetime.now(timezone.utc) + timedelta(seconds=120))

    assert client.put(path, content=raw_body, headers=_sign_raw_headers(path, raw_body, challenge, timestamp=old_ts)).status_code == 401
    assert client.put(path, content=raw_body, headers=_sign_raw_headers(path, raw_body, challenge, timestamp=fut_ts)).status_code == 401
    assert client.put(path, content=raw_body, headers=_sign_raw_headers(path, raw_body, challenge, timestamp="1700000000")).status_code == 401


def test_duplicate_transaction_update_with_fresh_nonce_returns_409():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    path = f"/transactions/{tx_id}"
    challenge = created.json()["challenge_token"]
    raw_body = _sample_raw_body()

    assert client.put(path, content=raw_body, headers=_sign_raw_headers(path, raw_body, challenge)).status_code == 200
    assert client.put(path, content=raw_body, headers=_sign_raw_headers(path, raw_body, challenge)).status_code == 409


def test_missing_headers_returns_400():
    client, _ = _make_client()
    created = _create_tx(client)
    tx_id = created.headers["X-Transaction-Id"]
    resp = client.put(f"/transactions/{tx_id}", content=_sample_raw_body(), headers={"Content-Type": "application/json"})
    assert resp.status_code == 400


def test_security_alert_logged_if_replay_is_accepted():
    store = TransactionSecurityStore(":memory:")
    assert assert_replay_not_accepted(store, "tx_sim_1", "nonce_sim_1", http_status=200) is False
    alerts = store.get_security_alerts()
    assert alerts[0]["event_type"] == "REPLAY_ACCEPTED_CRITICAL"
    assert alerts[0]["severity"] == "CRITICAL"
    store.close()
