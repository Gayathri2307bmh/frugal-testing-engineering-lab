# Frugal Testing / BuildNexTech — Section A Engineering Submission

Complete, executable engineering solution for **Q1 (Dynamic HTML5 Canvas Automation)**, **Q2 (Cryptographic API Replay Testing)**, and **Q3 (Shadow DOM & Accessibility Tree)**.

## Directory Structure

```text
FrugalTesting_Assignment/
├── Q1_Canvas_Automation/
│   ├── app/
│   │   ├── canvas.html
│   │   └── websocket_server.py
│   ├── tests/
│   │   └── test_canvas.py
│   ├── utils/
│   │   ├── pixel_detector.py
│   │   ├── websocket_interceptor.py
│   │   └── circuit_breaker.py
│   ├── requirements.txt
│   └── README.md
├── Q2_API_Replay_Testing/
│   ├── app/
│   │   └── main.py
│   ├── tests/
│   │   └── test_replay.py
│   ├── security/
│   │   └── hmac_auth.py
│   ├── requirements.txt
│   └── README.md
├── Q3_Shadow_DOM/
│   ├── app/
│   │   └── shadow_demo.html
│   ├── tests/
│   │   └── test_shadow_dom.py
│   ├── prompts/
│   │   └── accessibility_prompt.md
│   └── README.md
├── ACTUAL_TEST_REPORT.json
├── AI_CHANGE_LOG.md
└── MASTER_README.md
```

## Actual Verification Status (No Fabricated Results)

| Check | Status | Notes |
| --- | --- | --- |
| Browser/Playwright Q1 suite | **PASS** | 17/17 collected and passed with the WebSocket server running |
| Python/FastAPI Q2 suite | **PASS** | 14/14 passed in TestClient mode and 14/14 passed against live Uvicorn |
| Live Express Q2 suite | **PASS** | 6/6 passed against the Node workbench on port 3107 |
| Chromium Playwright/CDP Q3 suite | **PASS** | 9/9 passed under Chromium |
| Build and lint | **PASS** | Vite production build and `tsc --noEmit` passed |
| OS-level accessibility | **NOT RUN** | Windows UIA, macOS NSAccessibility, and Linux AT-SPI were not tested |

## Verified Limitations

- **Q1 WebSocket:** Binary frames, fragmented frames, oversized frames, ping/pong/control-frame edge cases, and malformed protocol headers are not covered.
- **Q2 Replay:** Python/SQLite and Express replay state are single-process/single-node mechanisms; distributed nonce coordination is not implemented. The suite verifies the explicitly listed tampering scenarios, but does not claim coverage for every possible encoding or distributed race.
- **Q3 Accessibility:** Chromium Playwright role locators, ARIA snapshots, and CDP AXTree checks are verified. OS-level Windows UIA, macOS NSAccessibility, and Linux AT-SPI testing remains untested.

## Quick Start on Windows (PowerShell)

```powershell
# Q2: FastAPI HMAC Replay Testing
cd FrugalTesting_Assignment\Q2_API_Replay_Testing
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:Q2_HMAC_SECRET = python -c "import secrets; print(secrets.token_hex(32))"
pytest -v

# Q3: Shadow DOM & Accessibility Tree
cd ..\Q3_Shadow_DOM
pip install pytest playwright
playwright install chromium
pytest -v

# Q1: Dynamic HTML5 Canvas & WebSocket Automation
cd ..\Q1_Canvas_Automation
pip install -r requirements.txt
playwright install chromium
# Terminal 1: python app\websocket_server.py
# Terminal 2: pytest -v

# Live Express workbench tests
cd ..\..
$env:PORT = "3107"
$env:Q2_HMAC_SECRET = "phase2-express-test-secret"
npm run dev

# In a second terminal:
cd FrugalTesting_Assignment\Q2_API_Replay_Testing
python -m pytest -v tests/test_express_replay.py
```

## Screenshot & Screen-Recording Checklist for Submission

1. **Q1 — Canvas + WebSocket:** Short 20-second recording showing gray cell turning green, mouse hovering, dragging +15px horizontally, clicking, and injecting `1.7` / `1e5` with error message while preserving valid state.
2. **Q1 — Test Output:** Screenshot of `pytest -v` passing all 17 tests in `Q1_Canvas_Automation/`.
3. **Q2 — API Replay Flow:** Screenshot of `POST /transactions` returning `X-Transaction-Id`, first `PUT` returning `200 OK`, exact replay `PUT` returning `409 Conflict`, and security alerts list.
4. **Q2 — Test Output:** Screenshot of `pytest -v` passing all 20 tests in `Q2_API_Replay_Testing/`, plus the 14-test live FastAPI run if recording each implementation separately.
5. **Q3 — Shadow DOM Inspector:** Screenshot of browser DevTools console showing `vault.shadowRoot === null` while the accessibility tree still shows `"Approve Release"`.
6. **Q3 — Test Output:** Screenshot of `pytest -v` passing all 9 tests in `Q3_Shadow_DOM/`.

## Beginner-Friendly Interview Explanations

### Q1 — Why is Canvas hard to automate?
An HTML5 `<canvas>` is just a flat grid of pixels—there are no DOM buttons inside it. Instead of fragile static coordinates or fixed `sleep()` waits, our code polls `getImageData()` inside `requestAnimationFrame()` to detect the exact frame when a gray cell turns green, calculates click/drag targets dynamically from `bounding_box()`, wraps interactions in a **Circuit Breaker** so stale frames or drift fail fast, and strictly validates WebSocket payloads so bad values like `1.7` or `1e5` never corrupt state.

### Q2 — How does raw-body HMAC-SHA512 prevent replay and tampering attacks?
Every `PUT` request is signed using `HMAC-SHA512(secret, METHOD\nPATH\nEXACT_RAW_BODY_BYTES\nLOCALIZED_ISO_MICROSECOND_TS\nCHALLENGE_TOKEN\nSALT_SEQUENCE\nNONCE)`. Because we sign the exact raw bytes received on the wire (before JSON parsing), even a single extra space or reordered key fails constant-time `hmac.compare_digest()` with `401`. Even if an attacker replays the exact untouched request, our single atomic SQLite `BEGIN IMMEDIATE` transaction rejects both the reused **nonce** and the already-finalized **transaction** with `409 Conflict` and writes a microsecond-timestamped security alert.

### Q3 — Why use the Accessibility Tree instead of CSS classes?
Modern apps often rotate CSS class names on every build and wrap components inside 3-level nested Shadow DOM. Playwright separates four layers: (1) role-based DOM locators (`get_by_role()`), (2) web ARIA snapshots (`locator.aria_snapshot()`), (3) Chromium CDP `Accessibility.getFullAXTree`, and (4) OS-level accessibility trees (not directly exposed by Playwright Python). Our suite uses runtime feature detection for layers 2–3 and documents the `closed` Shadow DOM boundary (`vault.shadowRoot === null`) honestly.
