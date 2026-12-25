# Q1: Dynamic HTML5 Canvas & WebSocket Automation

A locally hosted HTML5 Canvas grid with real-time WebSocket broadcasts, **Fibonacci-based jitter capped at 8000ms**, **browser-side `requestAnimationFrame` pixel-transition polling**, **dynamic coordinate calculation**, **hover + 15px X-drag + click**, a **Circuit Breaker**, and **strict corrupted numerical input rejection**.

## Architecture

```text
app/websocket_server.py (HTTP + RFC 6455 WebSocket, zero external deps)
   │  Fibonacci jitter schedule (capped at 8000ms)
   │  Strict integer validator (rejects 1.7, "1e5", NaN, Infinity, bool, OOB)
   ▼
app/canvas.html (4x4 HTML5 Canvas grid)
   │  Inactive cell: #94a3b8 (gray)  ──►  Active cell: #16a34a (green)
   ▼
tests/test_canvas.py (Playwright + pytest)
   ├── utils/websocket_interceptor.py  (route_web_socket + CDP observer)
   ├── utils/pixel_detector.py         (rAF polling + dynamic bounding-box math)
   └── utils/circuit_breaker.py        (CLOSED -> OPEN -> HALF_OPEN)
```

## Important Note on WebSocket Interception

Playwright's ordinary HTTP `page.route()` does **not** intercept WebSocket frames after the `101 Switching Protocols` handshake. This project uses:

1. `page.route_web_socket()` (Playwright 1.48+) for bidirectional frame inspection/injection across browsers.
2. Chromium CDP (`Network.webSocketFrameReceived` / `webSocketFrameSent`) as a passive fallback observer.

## Execution Commands

```bash
cd FrugalTesting_Assignment/Q1_Canvas_Automation
pip install -r requirements.txt
playwright install chromium

# Terminal 1: Start local HTTP + WebSocket testbed
python3 app/websocket_server.py

# Terminal 2: Run automated tests
pytest -v
```

### Windows (PowerShell)
```powershell
cd FrugalTesting_Assignment\Q1_Canvas_Automation
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
playwright install chromium
python app\websocket_server.py
```

## Expected vs. Actual Results

- **Actual verified result:** The complete Q1 suite collected and passed 17 tests with the WebSocket server running.
- The suite includes Fibonacci, numerical rejection, live RFC 6455 corruption/state preservation, coordinates/RGB, circuit breaker, genuine Playwright mouse interaction, and `route_web_socket()` coverage.
- **Server requirement:** Start `python app/websocket_server.py` before `pytest -v` so the live route-interception test can use port 8765. The test fixture can also start the server when the port is unavailable.
- **Remaining protocol coverage gaps:** Binary frames, fragmented frames, oversized frames, ping/pong/control edge cases, and malformed WebSocket protocol headers are not covered.

## Troubleshooting

- **Canvas pixel read returns all zeros:** Ensure `getContext('2d', { willReadFrequently: true })` is set and the cell is painted before sampling.
- **Coordinate drift across DPR/zoom:** Always compute click targets from `bounding_box()` (CSS viewport pixels), not raw `canvas.width` attributes.
- **Port 8765 busy:** Set `Q1_PORT=8766 python3 app/websocket_server.py`.
