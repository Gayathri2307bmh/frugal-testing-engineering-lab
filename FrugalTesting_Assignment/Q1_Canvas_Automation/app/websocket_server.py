"""Zero-dependency local HTTP + RFC 6455 WebSocket server for Q1 Canvas automation.

Features:
  - Serves `app/canvas.html` over HTTP (default: http://127.0.0.1:8765/).
  - Upgrades `/ws` to a real RFC 6455 WebSocket broadcasting grid updates.
  - Uses a configurable Fibonacci-based jitter schedule **capped at 8000ms**.
  - Validates all incoming numerical grid inputs strictly: rejects fractional
    values (e.g. 1.7), scientific notation (e.g. 1e5), NaN, Infinity, booleans,
    negatives, and out-of-bounds indices so silent state corruption cannot occur.
  - Exposes POST `/inject` so automated tests can inject corrupted payloads and
    confirm explicit error responses + preserved valid state.

Run locally:
    python3 app/websocket_server.py
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import math
import os
import random
import re
import struct
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

APP_DIR = Path(__file__).resolve().parent
CANVAS_HTML_PATH = APP_DIR / "canvas.html"

GRID_ROWS = 4
GRID_COLS = 4
MAX_JITTER_MS = 8000
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

# Strict regex rejecting fractional values (1.5) and scientific notation (1e3)
STRICT_INT_PATTERN = re.compile(r"^[0-9]+$")


def fibonacci_delay_ms(
    step: int,
    base_ms: int = 250,
    cap_ms: int = MAX_JITTER_MS,
    jitter_ratio: float = 0.0,
    rng: Optional[random.Random] = None,
) -> int:
    """Compute a Fibonacci-based delay in milliseconds, hard-capped at `cap_ms`.

    Examples with base_ms=250, cap_ms=8000, jitter_ratio=0:
      step 0 -> 250ms, 1 -> 250ms, 2 -> 500ms, 3 -> 750ms,
      4 -> 1250ms, 5 -> 2000ms, 6 -> 3250ms, 7 -> 5250ms, 8+ -> 8000ms (cap).
    """
    if step < 0:
        raise ValueError("Step must be non-negative.")
    a, b = 1, 1
    for _ in range(step):
        a, b = b, a + b
    raw = a * base_ms
    if jitter_ratio > 0:
        generator = rng if rng is not None else random
        factor = 1.0 + generator.uniform(-jitter_ratio, jitter_ratio)
        raw = int(round(raw * factor))
    return max(0, min(cap_ms, int(raw)))


def validate_grid_index(value: Any, name: str, upper_bound: int) -> int:
    """Strictly validate a grid coordinate or integer field.

    Explicitly rejects:
      - booleans (`True` is a subclass of `int` in Python)
      - fractional floats (`1.5`, `2.0` float literals)
      - scientific notation strings (`"1e5"`, `"2.0e1"`) or floats (`1e5`)
      - NaN / Infinity
      - negative or out-of-bounds indices
    """
    if isinstance(value, bool):
        raise ValueError(f"Field '{name}' must be an integer, not boolean.")
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"Field '{name}' must be finite (got {value!r}).")
        if not value.is_integer():
            raise ValueError(f"Field '{name}' must not be fractional (got {value!r}).")
        raise ValueError(f"Field '{name}' must be an integer type, not float/scientific ({value!r}).")
    if isinstance(value, str):
        if ("e" in value.lower()) or ("." in value):
            raise ValueError(
                f"Field '{name}' rejects fractional/scientific string input ({value!r})."
            )
        if not STRICT_INT_PATTERN.match(value.strip()):
            raise ValueError(f"Field '{name}' must be a non-negative integer string ({value!r}).")
        parsed = int(value.strip())
    elif isinstance(value, int):
        parsed = value
    else:
        raise ValueError(f"Field '{name}' has unsupported type {type(value).__name__}.")

    if parsed < 0 or parsed >= upper_bound:
        raise ValueError(f"Field '{name}' value {parsed} out of bounds [0, {upper_bound - 1}].")
    return parsed


def validate_state_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Validate an incoming state update payload and return a sanitized copy."""
    if not isinstance(payload, dict):
        raise ValueError("Payload must be a JSON object.")

    row = validate_grid_index(payload.get("row"), "row", GRID_ROWS)
    col = validate_grid_index(payload.get("col"), "col", GRID_COLS)
    raw_state = payload.get("state")
    if raw_state not in ("inactive", "active"):
        raise ValueError(f"Field 'state' must be 'inactive' or 'active' (got {raw_state!r}).")

    if "sequence" in payload:
        seq = validate_grid_index(payload["sequence"], "sequence", 1_000_000_000)
    else:
        seq = 0

    return {"row": row, "col": col, "state": raw_state, "sequence": seq}


def _encode_ws_text_frame(text: str) -> bytes:
    """Encode a UTF-8 string into an unmasked server-to-client RFC 6455 frame."""
    data = text.encode("utf-8")
    length = len(data)
    header = bytearray([0x81])  # FIN=1, opcode=1 (text)
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    return bytes(header) + data


async def _read_ws_frame(reader: asyncio.StreamReader) -> Tuple[int, bytes]:
    """Decode one client-to-server RFC 6455 WebSocket frame."""
    first_two = await reader.readexactly(2)
    b1, b2 = first_two[0], first_two[1]
    opcode = b1 & 0x0F
    masked = (b2 & 0x80) != 0
    length = b2 & 0x7F
    if length == 126:
        length = struct.unpack("!H", await reader.readexactly(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", await reader.readexactly(8))[0]
    mask_key = await reader.readexactly(4) if masked else b""
    payload = await reader.readexactly(length)
    if masked:
        payload = bytes(byte ^ mask_key[i % 4] for i, byte in enumerate(payload))
    return opcode, payload


class CanvasGridServer:
    """Local HTTP + WebSocket testbed with Fibonacci jitter broadcasts."""

    def __init__(self, host: str = "127.0.0.1", port: int = 8765) -> None:
        self.host = host
        self.port = port
        self.grid: List[List[str]] = [
            ["inactive" for _ in range(GRID_COLS)] for _ in range(GRID_ROWS)
        ]
        self.sequence = 0
        self.fib_step = 0
        self.clients: Set[asyncio.StreamWriter] = set()
        self.last_error: Optional[str] = None
        self._server: Optional[asyncio.base_events.Server] = None
        self._broadcast_task: Optional[asyncio.Task[None]] = None

    def apply_update(self, raw_payload: Dict[str, Any]) -> Dict[str, Any]:
        """Validate and apply a cell update without corrupting existing state."""
        clean = validate_state_payload(raw_payload)
        self.sequence += 1
        self.grid[clean["row"]][clean["col"]] = clean["state"]
        self.last_error = None
        return {
            "type": "state_update",
            "sequence": self.sequence,
            "row": clean["row"],
            "col": clean["col"],
            "state": clean["state"],
            "grid": self.grid,
            "delay_ms": fibonacci_delay_ms(self.fib_step),
        }

    async def broadcast(self, message: Dict[str, Any]) -> None:
        if not self.clients:
            return
        frame = _encode_ws_text_frame(json.dumps(message))
        stale: List[asyncio.StreamWriter] = []
        for writer in list(self.clients):
            try:
                writer.write(frame)
                await writer.drain()
            except (ConnectionError, OSError):
                stale.append(writer)
        for writer in stale:
            self.clients.discard(writer)

    async def _broadcast_loop(self) -> None:
        target_cells = [(1, 1), (2, 2), (0, 3), (3, 0)]
        idx = 0
        while True:
            delay_ms = fibonacci_delay_ms(self.fib_step, base_ms=250, cap_ms=MAX_JITTER_MS)
            await asyncio.sleep(delay_ms / 1000.0)
            row, col = target_cells[idx % len(target_cells)]
            next_state = "active" if self.grid[row][col] == "inactive" else "inactive"
            msg = self.apply_update({"row": row, "col": col, "state": next_state})
            msg["delay_ms"] = delay_ms
            msg["fib_step"] = self.fib_step
            await self.broadcast(msg)
            self.fib_step = (self.fib_step + 1) % 10
            idx += 1

    async def _handle_websocket(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        ws_key: str,
    ) -> None:
        accept_raw = (ws_key + WS_GUID).encode("ascii")
        accept = base64.b64encode(hashlib.sha1(accept_raw).digest()).decode("ascii")
        response = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        )
        writer.write(response.encode("ascii"))
        await writer.drain()

        # Send immediate snapshot BEFORE registering in broadcast set so a
        # background state_update can never overtake the initial snapshot.
        writer.write(
            _encode_ws_text_frame(
                json.dumps(
                    {
                        "type": "snapshot",
                        "sequence": self.sequence,
                        "rows": GRID_ROWS,
                        "cols": GRID_COLS,
                        "grid": self.grid,
                        "max_jitter_ms": MAX_JITTER_MS,
                    }
                )
            )
        )
        await writer.drain()
        self.clients.add(writer)

        try:
            while True:
                opcode, payload = await _read_ws_frame(reader)
                if opcode == 0x8:  # close
                    break
                if opcode == 0x1:  # text
                    try:
                        data = json.loads(payload.decode("utf-8"))
                        update = self.apply_update(data)
                        await self.broadcast(update)
                    except (ValueError, UnicodeDecodeError) as exc:
                        self.last_error = str(exc)
                        writer.write(
                            _encode_ws_text_frame(
                                json.dumps({"type": "error", "error": str(exc)})
                            )
                        )
                        await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError, OSError):
            pass
        finally:
            self.clients.discard(writer)
            writer.close()

    async def _send_http(
        self,
        writer: asyncio.StreamWriter,
        status_line: str,
        content_type: str,
        body: bytes,
    ) -> None:
        header = (
            f"HTTP/1.1 {status_line}\r\n"
            f"Content-Type: {content_type}\r\n"
            f"Content-Length: {len(body)}\r\n"
            "Connection: close\r\n\r\n"
        )
        writer.write(header.encode("ascii") + body)
        await writer.drain()
        writer.close()

    async def _handle_connection(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        try:
            request_line = (await reader.readline()).decode("ascii", errors="replace").strip()
            if not request_line:
                writer.close()
                return
            parts = request_line.split(" ")
            if len(parts) < 2:
                await self._send_http(writer, "400 Bad Request", "text/plain", b"Bad request")
                return
            method, path = parts[0], parts[1].split("?")[0]

            headers: Dict[str, str] = {}
            while True:
                line = await reader.readline()
                if not line or line in (b"\r\n", b"\n"):
                    break
                decoded = line.decode("ascii", errors="replace").strip()
                if ":" in decoded:
                    k, v = decoded.split(":", 1)
                    headers[k.strip().lower()] = v.strip()

            if path == "/ws" and headers.get("upgrade", "").lower() == "websocket":
                ws_key = headers.get("sec-websocket-key", "")
                if not ws_key:
                    await self._send_http(writer, "400 Bad Request", "text/plain", b"Missing WS key")
                    return
                await self._handle_websocket(reader, writer, ws_key)
                return

            if path == "/health":
                body = json.dumps({"status": "ok", "clients": len(self.clients), "sequence": self.sequence}).encode("utf-8")
                await self._send_http(writer, "200 OK", "application/json", body)
                return

            if path == "/inject" and method == "POST":
                content_length = int(headers.get("content-length", "0"))
                raw_body = await reader.readexactly(content_length) if content_length > 0 else b"{}"
                try:
                    data = json.loads(raw_body.decode("utf-8"))
                    update = self.apply_update(data)
                    await self.broadcast(update)
                    await self._send_http(writer, "200 OK", "application/json", json.dumps(update).encode("utf-8"))
                except (ValueError, UnicodeDecodeError) as exc:
                    self.last_error = str(exc)
                    err = json.dumps({"accepted": False, "error": str(exc), "grid": self.grid}).encode("utf-8")
                    await self._send_http(writer, "400 Bad Request", "application/json", err)
                return

            if path in ("/", "/canvas.html"):
                html = CANVAS_HTML_PATH.read_bytes()
                await self._send_http(writer, "200 OK", "text/html; charset=utf-8", html)
                return

            await self._send_http(writer, "404 Not Found", "text/plain", b"Not found")
        except (ConnectionError, OSError, asyncio.IncompleteReadError):
            writer.close()

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle_connection, self.host, self.port)
        self._broadcast_task = asyncio.create_task(self._broadcast_loop())
        print(f"Q1 Canvas WebSocket server running at http://{self.host}:{self.port}/")

    async def stop(self) -> None:
        if self._broadcast_task:
            self._broadcast_task.cancel()
        if self._server:
            self._server.close()
            await self._server.wait_closed()


async def main() -> None:
    port = int(os.environ.get("Q1_PORT", "8765"))
    server = CanvasGridServer(host="127.0.0.1", port=port)
    await server.start()
    try:
        await asyncio.Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        await server.stop()


if __name__ == "__main__":
    asyncio.run(main())
