"""Live HTTP security tests for the Express/Node Q2 workbench implementation."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import pytest
import requests

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ASSIGNMENT_ROOT = PROJECT_ROOT.parent.parent
PORT = 3107
BASE_URL = f"http://127.0.0.1:{PORT}"
SECRET = "phase2-express-test-secret"


@pytest.fixture(scope="module")
def express_server():
    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["Q2_HMAC_SECRET"] = SECRET
    # npm creates platform-specific shims: tsx.cmd on Windows, tsx on POSIX.
    tsx_launcher = "tsx.cmd" if os.name == "nt" else "tsx"
    process = subprocess.Popen(
        [str(ASSIGNMENT_ROOT / "node_modules" / ".bin" / tsx_launcher), "server.ts"],
        cwd=str(ASSIGNMENT_ROOT),
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(300):
            try:
                response = requests.get(f"{BASE_URL}/api/q1/state", timeout=0.25)
                if response.status_code == 200:
                    break
            except requests.RequestException:
                pass
        else:
            pytest.fail("Express workbench server did not become ready")
        reset = requests.post(f"{BASE_URL}/api/q2/reset", timeout=5)
        assert reset.status_code == 200
        yield BASE_URL
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def _timestamp() -> str:
    now = datetime.now(timezone.utc)
    micros = f"{now.microsecond:06d}"
    return now.strftime("%Y-%m-%dT%H:%M:%S") + f".{micros}+00:00"


def _create_transaction(base_url: str, transaction_id: str | None = None) -> requests.Response:
    body = {
        "amount": 250.00,
        "currency": "USD",
        "recipient": "Acme Vendor",
        "memo": "Invoice 402",
    }
    if transaction_id:
        body["transaction_id"] = transaction_id
    return requests.post(f"{base_url}/api/q2/transactions", json=body, timeout=5)


def _sign_headers(
    path: str,
    raw_body: bytes,
    challenge: str,
    nonce: str,
    timestamp: str | None = None,
    secret: str = SECRET,
    method: str = "PUT",
) -> dict:
    ts = timestamp or _timestamp()
    salt = "1:" + ("0" * 32)
    canonical = b"\n".join(
        [
            method.upper().encode("utf-8"),
            path.encode("utf-8"),
            raw_body,
            ts.encode("utf-8"),
            challenge.encode("utf-8"),
            salt.encode("utf-8"),
            nonce.encode("utf-8"),
        ]
    )
    signature = hmac.new(secret.encode("utf-8"), canonical, hashlib.sha512).hexdigest()
    return {
        "Content-Type": "application/json",
        "X-Signature": signature,
        "X-Timestamp": ts,
        "X-Challenge-Token": challenge,
        "X-Salt": salt,
        "X-Nonce": nonce,
    }


def _prepared_update(base_url: str) -> tuple[str, str, bytes, dict, str]:
    created = _create_transaction(base_url)
    assert created.status_code == 201
    tx_id = created.headers["X-Transaction-Id"]
    challenge = created.headers["X-Challenge-Token"]
    path = f"/api/q2/transactions/{tx_id}"
    raw_body = json.dumps(
        {
            "amount": 250.00,
            "currency": "USD",
            "recipient": "Acme Vendor",
            "memo": "Invoice 402",
            "status": "AUTHORIZED",
        },
        separators=(",", ":"),
    ).encode("utf-8")
    nonce = "phase2-" + os.urandom(8).hex()
    headers = _sign_headers(path, raw_body, challenge, nonce)
    return tx_id, path, raw_body, headers, challenge


def test_express_json_key_reordering_is_rejected(express_server):
    tx_id, path, _, headers, _ = _prepared_update(express_server)
    reordered = json.dumps(
        {
            "status": "AUTHORIZED",
            "memo": "Invoice 402",
            "recipient": "Acme Vendor",
            "currency": "USD",
            "amount": 250.00,
        },
        separators=(",", ":"),
    ).encode("utf-8")
    response = requests.put(
        f"{express_server}{path}",
        data=reordered,
        headers=headers,
        timeout=5,
    )
    assert tx_id
    assert response.status_code == 401


def test_express_http_method_tampering_is_rejected(express_server):
    _, path, raw_body, headers, challenge = _prepared_update(express_server)
    nonce = headers["X-Nonce"]
    headers = _sign_headers(path, raw_body, challenge, nonce, method="POST")
    response = requests.put(
        f"{express_server}{path}",
        data=raw_body,
        headers=headers,
        timeout=5,
    )
    assert response.status_code == 401


def test_express_request_path_tampering_is_rejected(express_server):
    tx_id, path, raw_body, headers, _ = _prepared_update(express_server)
    response = requests.put(
        f"{express_server}{path}-tampered",
        data=raw_body,
        headers=headers,
        timeout=5,
    )
    assert response.status_code == 404
    assert tx_id


def test_express_incorrect_hmac_secret_is_rejected(express_server):
    _, path, raw_body, _, challenge = _prepared_update(express_server)
    nonce = "incorrect-secret-" + os.urandom(8).hex()
    headers = _sign_headers(
        path,
        raw_body,
        challenge,
        nonce,
        secret="incorrect-hmac-secret",
    )
    response = requests.put(
        f"{express_server}{path}",
        data=raw_body,
        headers=headers,
        timeout=5,
    )
    assert response.status_code == 401


def test_express_duplicate_transaction_id_is_rejected(express_server):
    first = _create_transaction(express_server, "tx_duplicate_phase2_express")
    second = _create_transaction(express_server, "tx_duplicate_phase2_express")
    assert first.status_code == 201
    assert second.status_code == 409


def test_express_concurrent_replay_allows_exactly_one_200(express_server):
    _, path, raw_body, headers, _ = _prepared_update(express_server)
    workers = 8
    barrier = threading.Barrier(workers)

    def _fire(_):
        barrier.wait()
        return requests.put(
            f"{express_server}{path}",
            data=raw_body,
            headers=headers,
            timeout=5,
        ).status_code

    with ThreadPoolExecutor(max_workers=workers) as pool:
        statuses = list(pool.map(_fire, range(workers)))

    assert statuses.count(200) == 1
    assert statuses.count(409) == workers - 1
