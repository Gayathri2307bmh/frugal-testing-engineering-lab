# AI-Assisted Change Log & Human Review Record

This document records actual user prompts, critical review findings, architectural decisions, file modifications, and items requiring human verification on Windows/VS Code.

## Prompt & Decision Timeline

### Entry 5 — Full Repository QA and Final Validation
- **Prompt summary:** Perform complete inspection and executable validation of Q1, Q2, Q3, and the Node workbench.
- **Environment fixes:** Installed Q2 Python requirements and Node dependencies. Aligned esbuild with Vite 8.
- **Q1 fixes:** Replaced Playwright round-trip timing contamination with rAF-bound hover/drag/release interaction, and made the WebSocket test manage local server startup.
- **Latest verification:** Q1 17/17, Python/FastAPI Q2 14/14 in TestClient mode and 14/14 against live Uvicorn, Express Q2 6/6, Q3 9/9, npm build PASS, TypeScript check PASS, workbench startup PASS on port 3100.

### Entry 1 — Initial Assignment Implementation
- **Prompt summary:** Implement Section A (`Q1_Canvas_Automation`, `Q2_API_Replay_Testing`, `Q3_Shadow_DOM`) using Python 3, Playwright, FastAPI, Uvicorn, Requests, Pydantic, JavaScript, `hmac`/`hashlib`, and `pytest`, with zero fabricated test results and an interactive local workbench.
- **Actions taken:** Created full modular folder structure, initial Q1/Q2/Q3 code and READMEs, Express/React interactive testbench (`server.ts`, `src/`), and ran initial Python 3.11 stdlib verification (`ACTUAL_TEST_REPORT.json`).
- **Environment finding:** Sandbox contains Python 3.11.2 stdlib only (`pip`/`ensurepip`, `fastapi`, `uvicorn`, `requests`, `pydantic`, `pytest`, and Python `playwright` are unavailable).

### Entry 2 — UI Simplification & Readiness Upgrades
- **Prompt summary:** Make the web interface simpler, calmer, beginner-friendly, and more polished.
- **Actions taken:** Replaced dense sidebar layout with clean single-row top navigation (`Home`, `1. Canvas`, `2. API Security`, `3. Shadow DOM`, `Files`), added plain-English status feedback, collapsible advanced controls, `localStorage` milestone tracker, copyable Windows/Mac-Linux commands, visual Canvas `+15px X` drag arrow, 1-click Q2 sequence runner, Q3 nesting diagram, and instant file search.

### Entry 3 — Architecture Plan & Critical Review (No Code Modified)
- **Prompt summary:** Act as senior QA automation architect; audit existing plan & files critically without modifying code.
- **Key defects identified in audit:**
  1. `Q1/tests/test_canvas.py` contained prohibited `page.wait_for_timeout(120)` and never tested `utils/websocket_interceptor.py` or WS-path corruption injection.
  2. `Q1/tests/test_canvas.py` did not measure transition-to-interaction latency against the **30–100 ms** requirement.
  3. `Q2/security/hmac_auth.py` used two separate SQLite commits instead of one atomic `BEGIN IMMEDIATE` transaction, lacked `<150 ms` replay test, lacked `threading.Barrier` concurrency test, and omitted `nonce`/`method`/`path` from the signature.
  4. `Q3/tests/test_shadow_dom.py` contained prohibited `page.wait_for_timeout(1500)` and called deprecated/removed `page.accessibility.snapshot()` without feature detection.
  5. `Q3/prompts/accessibility_prompt.md` included generic state properties not mapped directly to real `aria_snapshot()` / CDP `Accessibility.getFullAXTree` fields.
  6. `AI_CHANGE_LOG.md` did not exist yet.

### Entry 4 — Approved Implementation with Mandatory Raw-Body HMAC Correction
- **Prompt summary:** Proceed with Phases 1–5 with mandatory correction: Q2 HMAC-SHA512 **MUST sign exact raw request-body bytes** (never silently replaced with sorted/re-serialized JSON), use **localized microsecond timestamps** and **salt sequence** alongside the server challenge token, and may additionally bind HTTP method, request path, and unique nonce.
- **Changes implemented in this turn:**
  - `AI_CHANGE_LOG.md` (created): This record.
  - `Q2_API_Replay_Testing/security/hmac_auth.py` (updated): Raw-byte HMAC-SHA512 (`method + path + raw_body + localized_microsecond_ts + challenge_token + salt_sequence + nonce`), microsecond ISO-8601 validator, single atomic SQLite `BEGIN IMMEDIATE` transaction, `request_audit_log` table with ISO-8601 microsecond timestamps, HTTP status codes, and latency.
  - `Q2_API_Replay_Testing/app/main.py` (updated): Reads `await request.body()` raw bytes before Pydantic validation, verifies signature against exact raw bytes, records request audit entries, returns rich challenge headers.
  - `Q2_API_Replay_Testing/tests/test_replay.py` (updated): Raw-byte whitespace/key-order sensitivity tests, `< 150 ms` identical replay test, `threading.Barrier(10)` concurrent replay atomicity test, microsecond timestamp validation, audit trail assertions.
  - `Q3_Shadow_DOM/tests/test_shadow_dom.py` (updated): Removed `wait_for_timeout(1500)` → `page.wait_for_function`, explicit 3-level nesting check, runtime Playwright version + accessibility API feature detection (`aria_snapshot()` → CDP `Accessibility.getFullAXTree` → legacy fallback), clear separation from role locators and OS a11y trees.
  - `Q3_Shadow_DOM/prompts/accessibility_prompt.md` (updated): Strictly grounded in real `aria_snapshot()` YAML and CDP `Accessibility.getFullAXTree` fields; zero invented properties; zero hidden CoT.
  - `Q1_Canvas_Automation/app/canvas.html` (updated): Added deterministic ready hook (`window.__canvasStateReady`), WebSocket error handling for corrupted frames (including raw non-JSON & invalid numeric values), preserved prior valid state, and browser-side timing instrumentation (`window.__lastInteractionMetrics`).
  - `Q1_Canvas_Automation/utils/pixel_detector.py` (updated): Records `tDetected` inside `requestAnimationFrame()` on the exact transition frame.
  - `Q1_Canvas_Automation/utils/websocket_interceptor.py` (updated): Added `make_corrupting_transform()` helper and clearer WS frame modification hooks.
  - `Q1_Canvas_Automation/app/websocket_server.py` (updated): Fixed live race condition caught by real WS test by sending the initial `snapshot` frame before adding `writer` to `self.clients` so broadcasts cannot overtake the snapshot.
  - `Q1_Canvas_Automation/tests/test_canvas.py` (updated): Removed unused imports (`threading`, `time`, `ThreadingHTTPServer`), removed `wait_for_timeout(120)` → `page.wait_for_function`, added real `route_web_socket()` frame interception + corruption injection test, measured exact transition→interaction latency against **30–100 ms**, added seeded jitter-ratio tests (`0..8000 ms`), and live stale-frame circuit breaker recovery test.
  - `server.ts` & `src/components/Q2ReplayLab.tsx` (updated): Synced live interactive web lab `/api/q2/*` with the mandatory exact raw-body bytes HMAC-SHA512 + localized ISO-8601 microsecond timestamp + salt sequence + method/path/nonce binding specification.
  - `Q2_API_Replay_Testing/README.md` & `MASTER_README.md` (updated): Updated architecture formulas, verification table, and Q3 4-layer accessibility note.
  - `ACTUAL_TEST_REPORT.json` (regenerated): Real Python 3.11 outputs only (9/9 `py_compile`, 3/3 AST zero-sleep audit, Q1 live WS + race fix + corruption rejection, Q2 raw-body HMAC + `0.308ms` replay + 10-thread `[200]+[409]*9` race, Q3 static contract check).

## Human Review Checklist (Before Final Submission)

- [ ] Review `Q2_API_Replay_Testing/security/hmac_auth.py` to confirm raw-body signing matches your evaluation rubric.
- [x] Run `pytest -v` locally on Windows/VS Code inside Q1, Q2, and Q3.
- [x] Record and assert Q1 measured `elapsed_ms` within `30–100 ms`; the current genuine mouse test passes.
- [ ] Capture genuine screenshots of each `pytest -v` run and browser DevTools (`vault.shadowRoot === null`).
- [ ] Never commit real secrets (`Q2_HMAC_SECRET`) to Git or submission zips.
