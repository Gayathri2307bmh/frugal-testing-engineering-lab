# Q2: Cryptographic API Replay Testing

A local FastAPI + Pydantic + SQLite service that protects state-changing transaction updates with **HMAC-SHA512 request signing**, **constant-time signature verification**, **timestamp freshness validation**, **atomic nonce deduplication**, and **single-use transaction challenge guards**.

## Architecture

```text
Client (pytest / Requests / Workbench UI)
   │
   ├── 1. POST /transactions ─────────────────────────► FastAPI Server
   │      ◄─ 201 Created                                 - Generates tx_id (X-Transaction-Id header)
   │         X-Transaction-Id: tx_...                    - Generates CSPRNG challenge_token
   │         challenge_token + timestamp                 - Stores PENDING row in SQLite
   │
   ├── 2. PUT /transactions/{tx_id} (1st valid) ──────► FastAPI Server
   │      Headers: X-Signature (HMAC-SHA512),            - Validates timestamp window (±60s)
   │      X-Timestamp, X-Challenge-Token, X-Salt,        - Verifies challenge_token match
   │      X-Nonce                                        - Constant-time hmac.compare_digest()
   │      ◄─ 200 OK                                      - Inserts nonce into SQLite (UNIQUE)
   │                                                     - Updates row where update_count = 0
   │
   └── 3. PUT /transactions/{tx_id} (exact replay) ───► FastAPI Server
          ◄─ 409 Conflict                                - Nonce already exists / row updated
                                                         - Logs SECURITY_ALERT to SQLite & logs
```

## Raw-Body HMAC-SHA512 Construction (Mandatory Specification)

```text
canonical_bytes = (
    METHOD.upper() + "\n"
    + PATH + "\n"
    + EXACT_RAW_BODY_BYTES + "\n"
    + LOCALIZED_ISO_MICROSECOND_TIMESTAMP + "\n"
    + CHALLENGE_TOKEN + "\n"
    + SALT_SEQUENCE + "\n"
    + NONCE
)
X-Signature = HMAC-SHA512(Q2_HMAC_SECRET, canonical_bytes).hexdigest()
```

The server reads `raw_body: bytes = await request.body()` **before** parsing JSON via Pydantic `model_validate_json(raw_body)`. Changing even one whitespace character, key order, decimal representation, HTTP method, request path, or nonce invalidates the signature immediately under constant-time `hmac.compare_digest()`.

## Concurrency & Audit Guarantees

- **Single Atomic SQLite Transaction (`BEGIN IMMEDIATE`):** Reserves the unique `nonce` and transitions `update_count = 0 -> 1` in one indivisible transaction. Under a 10-thread `threading.Barrier` replay race, exactly **1 thread receives `200 OK`** and **9 threads receive `409 Conflict`**.
- **Request Audit Log (`GET /security/audit`):** Persists microsecond ISO-8601 received timestamps, client timestamps, HTTP statuses, latency in milliseconds, and outcomes.
- **Security Alerts (`GET /security/alerts`):** Logs every blocked replay (`409`) and signature/timestamp violation (`401`), plus `REPLAY_ACCEPTED_CRITICAL` if a replay ever slips through.

## Setup & Execution Commands

### Linux / macOS
```bash
cd FrugalTesting_Assignment/Q2_API_Replay_Testing
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Generate a strong ephemeral secret (do NOT hardcode secrets)
export Q2_HMAC_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"

# Start server
uvicorn app.main:app --reload --port 8000

# In another terminal, run pytest against the live server
Q2_BASE_URL=http://127.0.0.1:8000 pytest -v
```

### Windows (PowerShell)
```powershell
cd FrugalTesting_Assignment\Q2_API_Replay_Testing
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt

$env:Q2_HMAC_SECRET = python -c "import secrets; print(secrets.token_hex(32))"
uvicorn app.main:app --reload --port 8000

# In a second terminal:
$env:Q2_BASE_URL = "http://127.0.0.1:8000"
pytest -v
```

### Fast In-Process Test Mode (no server needed)
```bash
pytest -v
```

### Express Live Integration Mode
```powershell
cd <repository-root>
$env:PORT="3107"
$env:Q2_HMAC_SECRET="phase2-express-test-secret"
npm run dev

# In a second terminal:
cd FrugalTesting_Assignment\Q2_API_Replay_Testing
python -m pytest -v tests/test_express_replay.py
```

## Expected vs. Actual Test Results

- **Latest executable verification (Windows Python 3.14.2, see `../ACTUAL_TEST_REPORT.json`):**
  - Python/FastAPI suite: **14 tests passed** in TestClient mode and against live Uvicorn.
  - Live Express suite: **6 tests passed** against the Node workbench.
  - Complete Q2 pytest run: **20 tests passed**.
  - Verified cases include raw-body sensitivity, key reordering, method/path tampering, incorrect secrets, duplicate IDs, timestamp/nonce validation, replay, and concurrent replay.
- **Run separately:**
  - FastAPI only: `python -m pytest -v tests/test_replay.py`
  - Express only: `python -m pytest -v tests/test_express_replay.py`
  - Complete Q2 suite: `python -m pytest -v`

## Production Limitations of SQLite Store

1. **Single-node lock:** SQLite is ideal for local demos and single-process CI, but cannot coordinate nonces across horizontally scaled API replicas.
2. **Nonce TTL pruning:** Production systems should use Redis (`SET nonce 1 NX EX 300`) to expire nonces automatically without unbounded table growth.
3. **Key rotation:** Support versioned signing keys (`X-Key-Id`) stored in KMS/Vault with overlapping rotation windows.
4. **TLS enforcement:** Always serve behind HTTPS/TLS so headers and raw request bodies cannot be intercepted on the wire.

## Troubleshooting

- **`401 Timestamp must be localized ISO-8601 with 6-digit microseconds and timezone offset`**: Send e.g. `2026-12-24T06:53:31.924972+00:00` (not Unix epoch seconds).
- **`401 Invalid raw-body HMAC-SHA512 signature`**: Ensure both client and server sign the **exact raw bytes** sent on the wire with the same `Q2_HMAC_SECRET` (do not re-serialize JSON after signing).
- **`409 Conflict` on first try**: You likely reused a `transaction_id` or `nonce` from a previous manual request.

## Completed vs. Local-Only Requirements

- [x] POST creates transaction and returns `X-Transaction-Id`, `X-Challenge-Token`, `X-Timestamp`
- [x] Server-side challenge token, salt sequence & localized microsecond timestamp generated
- [x] PUT verifies dynamic HMAC-SHA512 over **exact raw body bytes** + method + path + timestamp + challenge + salt sequence + nonce
- [x] Constant-time verification (`hmac.compare_digest`)
- [x] Single atomic SQLite `BEGIN IMMEDIATE` transaction prevents concurrent replay races
- [x] Duplicate PUT rejected with HTTP `409 Conflict` (verified `< 150 ms` and across 10 concurrent threads)
- [x] Request audit log (`GET /security/audit`) and security alerts (`GET /security/alerts`) with microsecond timestamps
- [x] `security/hmac_auth.py` verified via Python 3.11 real execution
- [ ] Run `pytest -v` against Uvicorn locally (requires `pip install -r requirements.txt` on your machine)
