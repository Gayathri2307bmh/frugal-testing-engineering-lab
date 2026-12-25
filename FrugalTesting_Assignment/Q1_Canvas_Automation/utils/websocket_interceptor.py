"""Playwright WebSocket interception utilities and limitations guide.

IMPORTANT TECHNICAL NOTE
------------------------
Ordinary HTTP routing (`page.route("**/*", ...)`) does **NOT** intercept
WebSocket frame payloads after the initial HTTP 101 Upgrade handshake.

Playwright provides two supported mechanisms for WebSocket observability:
  1. `page.route_web_socket(url_pattern, handler)` (Playwright 1.48+):
     Intercepts, inspects, modifies, delays, or mocks bidirectional WS frames
     directly inside Playwright across Chromium, Firefox, and WebKit.
  2. Chrome DevTools Protocol (CDP) via `context.new_cdp_session(page)`:
     Observes `Network.webSocketFrameReceived` and `Network.webSocketFrameSent`
     events (Chromium-only, read-only passive observation).
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional


@dataclass
class RecordedFrame:
    """Single captured WebSocket message frame."""

    direction: str  # "received" | "sent" | "modified_outbound"
    raw: str
    parsed: Optional[Dict[str, Any]] = None


def make_corrupting_transform(corrupted_row: Any = 1.7) -> Callable[[str], str]:
    """Return a transform that rewrites the next `state_update` frame to inject corruption."""

    def _transform(raw: str) -> str:
        try:
            obj = json.loads(raw)
        except ValueError:
            return raw
        if isinstance(obj, dict) and obj.get("type") == "state_update":
            corrupted = {**obj, "row": corrupted_row}
            return json.dumps(corrupted)
        return raw

    return _transform


@dataclass
class WebSocketFrameRecorder:
    """Collects and optionally rewrites WebSocket frames via route_web_socket or CDP."""

    frames: List[RecordedFrame] = field(default_factory=list)

    def record(self, direction: str, raw_payload: str) -> None:
        parsed: Optional[Dict[str, Any]] = None
        try:
            obj = json.loads(raw_payload)
            if isinstance(obj, dict):
                parsed = obj
        except (TypeError, ValueError):
            parsed = None
        self.frames.append(RecordedFrame(direction=direction, raw=str(raw_payload), parsed=parsed))

    def attach_playwright_route(
        self,
        page: Any,
        url_pattern: str = "**/ws",
        transform_incoming: Optional[Callable[[str], str]] = None,
    ) -> None:
        """Intercept and optionally modify WebSocket frames via `route_web_socket`."""

        def _handle(ws: Any) -> None:
            server = ws.connect_to_server()

            def _on_server_message(message: Any) -> None:
                raw = message if isinstance(message, str) else str(message)
                self.record("received", raw)
                outbound = transform_incoming(raw) if transform_incoming else raw
                if outbound != raw:
                    self.record("modified_outbound", outbound)
                ws.send(outbound)

            def _on_client_message(message: Any) -> None:
                raw = message if isinstance(message, str) else str(message)
                self.record("sent", raw)
                server.send(raw)

            server.on_message(_on_server_message)
            ws.on_message(_on_client_message)

        page.route_web_socket(url_pattern, _handle)

    def attach_cdp_observer(self, page: Any) -> Any:
        """Attach a read-only Chromium CDP WebSocket frame observer."""
        cdp = page.context.new_cdp_session(page)
        cdp.send("Network.enable")

        def _on_received(event: Dict[str, Any]) -> None:
            payload = event.get("response", {}).get("payloadData", "")
            self.record("received", str(payload))

        def _on_sent(event: Dict[str, Any]) -> None:
            payload = event.get("response", {}).get("payloadData", "")
            self.record("sent", str(payload))

        cdp.on("Network.webSocketFrameReceived", _on_received)
        cdp.on("Network.webSocketFrameSent", _on_sent)
        return cdp
