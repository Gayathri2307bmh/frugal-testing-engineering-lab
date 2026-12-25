"""Pytest suite for Q1: Dynamic HTML5 Canvas & WebSocket Automation.

Covers:
  - Fibonacci jitter schedule (deterministic + randomized jitter) hard-capped at 8000ms
  - Corrupted numerical state rejection (fractional, scientific notation, NaN, Inf, bool, OOB)
  - Live WebSocket frame interception & controlled modification via `page.route_web_socket()`
  - Corrupted numerical payload injected THROUGH the WebSocket response path
  - Browser-side `requestAnimationFrame` pixel polling with NO static sleeps
  - Exact latency measurement from pixel transition detection -> hover + 15px drag + click
    evaluated strictly against the assignment's 30–100 ms target budget
  - Circuit breaker stale-frame trip, blocking, and HALF_OPEN -> CLOSED recovery
"""

from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
import json
import os
import random
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from app.websocket_server import (  # noqa: E402
    CanvasGridServer,
    MAX_JITTER_MS,
    fibonacci_delay_ms,
    validate_state_payload,
)
from utils.circuit_breaker import CircuitBreaker, CircuitBreakerOpenError, CircuitState  # noqa: E402
from utils.pixel_detector import (  # noqa: E402
    ACTIVE_GREEN_RGB,
    INACTIVE_GRAY_RGB,
    RAF_POLL_SCRIPT,
    CanvasRect,
    calculate_cell_center,
    is_active_green,
    is_gray_inactive,
)
from utils.websocket_interceptor import WebSocketFrameRecorder, make_corrupting_transform  # noqa: E402

CANVAS_URL = (PROJECT_ROOT / "app" / "canvas.html").as_uri()


@pytest.fixture(scope="session")
def canvas_websocket_server():
    base_url = os.environ.get("Q1_BASE_URL", "http://127.0.0.1:8765")
    host_port = base_url.rsplit("://", 1)[1].split("/", 1)[0]
    host, _, port_text = host_port.rpartition(":")
    host = host or "127.0.0.1"
    port = int(port_text or "8765")

    def can_connect() -> bool:
        try:
            with socket.create_connection((host, port), timeout=0.1):
                return True
        except OSError:
            return False

    if can_connect():
        yield base_url
        return

    env = os.environ.copy()
    env["Q1_PORT"] = str(port)
    process = subprocess.Popen(
        [sys.executable, str(PROJECT_ROOT / "app" / "websocket_server.py")],
        cwd=str(PROJECT_ROOT),
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        if can_connect():
            yield base_url
            process.terminate()
            process.wait(timeout=5)
            return
    process.terminate()
    process.wait(timeout=5)
    pytest.fail(f"Could not start Q1 WebSocket server at {base_url}")


def test_fibonacci_jitter_deterministic_and_randomized_capped_at_8000ms():
    assert fibonacci_delay_ms(0, base_ms=250) == 250
    assert fibonacci_delay_ms(4, base_ms=250) == 1250
    assert fibonacci_delay_ms(8, base_ms=250) == MAX_JITTER_MS
    assert fibonacci_delay_ms(25, base_ms=250) == 8000

    # Verify non-zero jitter stays strictly within [0, 8000] ms across seeded samples.
    rng = random.Random(42)
    for step in range(25):
        for _ in range(10):
            delay = fibonacci_delay_ms(step, base_ms=250, cap_ms=8000, jitter_ratio=0.25, rng=rng)
            assert 0 <= delay <= 8000


@pytest.mark.parametrize(
    "bad_row",
    [1.7, 2.0, "1.5", "1e5", "2.3e-1", float("nan"), float("inf"), True, -1, 4, None],
)
def test_corrupted_numerical_inputs_are_rejected(bad_row):
    with pytest.raises(ValueError):
        validate_state_payload({"row": bad_row, "col": 1, "state": "active"})


def test_live_websocket_corrupted_frames_preserve_grid_and_valid_updates_work():
    async def _exercise():
        server = CanvasGridServer(host="127.0.0.1", port=0)
        network_server = await asyncio.start_server(
            server._handle_connection,
            server.host,
            server.port,
        )
        selected_socket = network_server.sockets[0].getsockname()
        port = selected_socket[1]
        reader, writer = await asyncio.open_connection("127.0.0.1", port)

        def _encode_masked_text(text):
            payload = text.encode("utf-8")
            mask_key = b"\x12\x34\x56\x78"
            length = len(payload)
            if length < 126:
                header = bytes([0x81, 0x80 | length])
            elif length < 65536:
                header = bytes([0x81, 0x80 | 126]) + struct.pack("!H", length)
            else:
                header = bytes([0x81, 0x80 | 127]) + struct.pack("!Q", length)
            masked = bytes(byte ^ mask_key[index % 4] for index, byte in enumerate(payload))
            return header + mask_key + masked

        async def _read_server_text_frame():
            first_two = await reader.readexactly(2)
            length = first_two[1] & 0x7F
            if length == 126:
                length = struct.unpack("!H", await reader.readexactly(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", await reader.readexactly(8))[0]
            payload = await reader.readexactly(length)
            return json.loads(payload.decode("utf-8"))

        ws_key = base64.b64encode(b"Q1-phase3-test-key").decode("ascii")
        writer.write(
            (
                "GET /ws HTTP/1.1\r\n"
                "Host: 127.0.0.1\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {ws_key}\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n"
            ).encode("ascii")
        )
        await writer.drain()
        while True:
            line = await reader.readline()
            if line in (b"\r\n", b"\n", b""):
                break

        snapshot = await _read_server_text_frame()
        assert snapshot["type"] == "snapshot"
        assert snapshot["grid"] == server.grid

        invalid_payloads = [
            {"type": "state_update", "row": 1.7, "col": 1, "state": "active"},
            {"type": "state_update", "row": "1e5", "col": 1, "state": "active"},
            {"type": "state_update", "row": float("nan"), "col": 1, "state": "active"},
            {"type": "state_update", "row": float("inf"), "col": 1, "state": "active"},
            {"type": "state_update", "row": float("-inf"), "col": 1, "state": "active"},
            {"type": "state_update", "row": True, "col": 1, "state": "active"},
            {"type": "state_update", "row": 4, "col": 1, "state": "active"},
            {"type": "state_update", "row": 1, "col": -1, "state": "active"},
        ]

        for payload in invalid_payloads:
            state_before = copy.deepcopy(server.grid)
            writer.write(_encode_masked_text(json.dumps(payload)))
            await writer.drain()
            error = await _read_server_text_frame()
            assert error["type"] == "error"
            assert isinstance(error["error"], str) and error["error"]
            assert server.grid == state_before

        state_before = copy.deepcopy(server.grid)
        writer.write(
            _encode_masked_text(
                json.dumps(
                    {"type": "state_update", "row": 2, "col": 2, "state": "active"}
                )
            )
        )
        await writer.drain()
        update = await _read_server_text_frame()
        assert update["type"] == "state_update"
        assert update["row"] == 2
        assert update["col"] == 2
        expected_valid_grid = copy.deepcopy(state_before)
        expected_valid_grid[2][2] = "active"
        assert server.grid == expected_valid_grid

        state_before = copy.deepcopy(server.grid)
        writer.write(_encode_masked_text("{not-valid-json"))
        await writer.drain()
        malformed_error = await _read_server_text_frame()
        assert malformed_error["type"] == "error"
        assert "JSON" in malformed_error["error"] or "property name" in malformed_error["error"]
        assert server.grid == state_before

        writer.close()
        await writer.wait_closed()
        network_server.close()
        await network_server.wait_closed()

    asyncio.run(_exercise())


def test_dynamic_coordinate_calculation_and_color_classifiers():
    rect = CanvasRect(x=100, y=50, width=640, height=360)
    assert calculate_cell_center(rect, rows=4, cols=4, row=1, col=2) == (500.0, 185.0)
    assert is_gray_inactive(INACTIVE_GRAY_RGB) is True
    assert is_active_green(ACTIVE_GREEN_RGB) is True
    assert is_active_green(INACTIVE_GRAY_RGB) is False


def test_circuit_breaker_stale_frame_and_recovery():
    now = [0.0]
    breaker = CircuitBreaker(
        failure_threshold=2,
        recovery_timeout_seconds=5.0,
        max_drift_px=4.0,
        max_stale_ms=8000.0,
        clock=lambda: now[0],
    )
    assert breaker.check_frame_freshness(9200.0) is False
    assert breaker.state is CircuitState.CLOSED
    assert breaker.check_frame_freshness(9500.0) is False
    assert breaker.state is CircuitState.OPEN

    with pytest.raises(CircuitBreakerOpenError):
        breaker.call(lambda: "blocked")

    now[0] = 6.0
    assert breaker.call(lambda: "recovered") == "recovered"
    assert breaker.state is CircuitState.CLOSED


def test_playwright_raf_pixel_transition_and_30_to_100ms_timing(page):
    """Event-driven rAF test (zero static sleeps) measuring exact interaction latency."""
    page.goto(CANVAS_URL)
    page.wait_for_function("() => window.__canvasTestApi && window.__canvasTestApi.isReady()")

    box = page.locator("#grid-canvas").bounding_box()
    cx, cy = calculate_cell_center(
        CanvasRect(x=box["x"], y=box["y"], width=box["width"], height=box["height"]),
        rows=4,
        cols=4,
        row=1,
        col=1,
    )

    poll_args = {
        "selector": "#grid-canvas",
        "row": 1,
        "col": 1,
        "rows": 4,
        "cols": 4,
        "timeoutMs": 3000,
    }
    page.evaluate(
        f"() => {{ window.__rafPromise = ({RAF_POLL_SCRIPT})({json.dumps(poll_args)}); }}"
    )
    page.wait_for_function("() => window.__rafObserverArmed === true", timeout=2000)
    page.get_by_role("button", name="Activate Cell (1,1)").click()
    result = page.evaluate("() => window.__rafPromise")
    assert result["ok"] is True and result["transitioned"] is True and result["sawGray"] is True
    t_detected_perf_ms = float(result["tDetectedPerfMs"])

    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move(cx + 15, cy)
    page.mouse.up()

    state = page.evaluate("() => window.__canvasTestApi.getState()")
    assert state["selectedCell"] == {"r": 1, "c": 1}
    assert state["dragDistancePx"] == 15

    elapsed_ms = state["lastPointerUpPerfMs"] - t_detected_perf_ms
    print(f"Q1 measured transition -> interaction latency: {elapsed_ms:.2f} ms (target: 30-100 ms)")
    assert 30.0 <= elapsed_ms <= 100.0, (
        f"Actual measured latency {elapsed_ms:.2f}ms outside required 30-100ms window."
    )


def test_websocket_frame_interception_and_corrupted_ws_response_path(
    page,
    canvas_websocket_server,
):
    """Proves actual WS frame modification + frontend exception handling via route_web_socket.

    Requires local `python3 app/websocket_server.py` running on ws://127.0.0.1:8765/ws
    (or set Q1_BASE_URL).
    """
    base_url = canvas_websocket_server
    recorder = WebSocketFrameRecorder()
    injected = {"done": False}

    def _modify_frame(raw: str) -> str:
        # First update activates (2,3); second update injects corrupted fractional row=1.7.
        try:
            obj = json.loads(raw)
        except ValueError:
            return raw
        if isinstance(obj, dict) and obj.get("type") == "state_update":
            if not injected["done"]:
                injected["done"] = True
                return json.dumps({**obj, "row": 2, "col": 3, "state": "active"})
            return make_corrupting_transform(1.7)(raw)
        return raw

    recorder.attach_playwright_route(page, "**/ws", transform_incoming=_modify_frame)
    page.goto(base_url)
    page.wait_for_function("() => window.__canvasTestApi.isWsConnected()", timeout=5000)

    # Wait until modified valid update and corrupted WS frame have both been processed.
    page.wait_for_function(
        "() => window.__canvasTestApi.getState().grid[2][3] === 'active'",
        timeout=10000,
    )
    page.wait_for_function(
        "() => window.__canvasTestApi.getState().errorCount >= 1",
        timeout=10000,
    )

    state = page.evaluate("() => window.__canvasTestApi.getState()")
    assert state["grid"][2][3] == "active"  # valid modified frame applied & preserved
    assert "fractional" in (state["lastError"] or "").lower()
    assert any(f.direction == "modified_outbound" for f in recorder.frames)
