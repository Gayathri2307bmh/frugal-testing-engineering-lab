"""Dynamic Canvas coordinate math & requestAnimationFrame pixel-transition detector.

Provides:
  1. `calculate_cell_center(...)`: Computes click/drag target coordinates
     dynamically from live Canvas dimensions and grid position (row, col).
  2. `is_gray_color(...)` / `is_active_green(...)`: Classifies RGBA pixels so
     tests can detect gray-inactive -> green-active state transitions.
  3. `RAF_POLL_SCRIPT`: Browser-side JavaScript snippet executed via
     Playwright `page.evaluate(...)` that polls `getImageData()` inside
     `window.requestAnimationFrame()` and records exact `tDetectedPerfMs`.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Tuple

INACTIVE_GRAY_RGB = (148, 163, 184)  # #94a3b8
ACTIVE_GREEN_RGB = (22, 163, 74)     # #16a34a


@dataclass(frozen=True)
class CanvasRect:
    """Bounding box of the <canvas> element in CSS viewport pixels."""

    x: float
    y: float
    width: float
    height: float


def calculate_cell_center(
    rect: CanvasRect,
    rows: int,
    cols: int,
    row: int,
    col: int,
) -> Tuple[float, float]:
    """Compute the viewport (x, y) center of a grid cell dynamically."""
    if rows <= 0 or cols <= 0:
        raise ValueError("Grid rows and cols must be positive integers.")
    if rect.width <= 0 or rect.height <= 0:
        raise ValueError("Canvas width and height must be positive.")
    if not (0 <= row < rows) or not (0 <= col < cols):
        raise ValueError(f"Cell ({row}, {col}) is outside {rows}x{cols} grid.")

    cell_w = rect.width / cols
    cell_h = rect.height / rows
    center_x = rect.x + (col + 0.5) * cell_w
    center_y = rect.y + (row + 0.5) * cell_h
    return (round(center_x, 2), round(center_y, 2))


def color_distance(rgb_a: Tuple[int, int, int], rgb_b: Tuple[int, int, int]) -> float:
    return (
        (rgb_a[0] - rgb_b[0]) ** 2
        + (rgb_a[1] - rgb_b[1]) ** 2
        + (rgb_a[2] - rgb_b[2]) ** 2
    ) ** 0.5


def is_gray_inactive(rgb: Tuple[int, int, int], tolerance: float = 28.0) -> bool:
    return color_distance(rgb, INACTIVE_GRAY_RGB) <= tolerance


def is_active_green(rgb: Tuple[int, int, int], tolerance: float = 40.0) -> bool:
    return color_distance(rgb, ACTIVE_GREEN_RGB) <= tolerance


# Browser-side requestAnimationFrame polling script recording exact tDetectedPerfMs.
RAF_POLL_SCRIPT = r"""
({ selector, row, col, rows, cols, timeoutMs }) => {
  window.__rafObserverArmed = false;
  return new Promise((resolve) => {
    const canvas = document.querySelector(selector);
    if (!canvas) {
      resolve({ ok: false, reason: `Canvas '${selector}' not found.` });
      return;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      resolve({ ok: false, reason: 'Unable to acquire 2D canvas context.' });
      return;
    }

    const cellW = canvas.width / cols;
    const cellH = canvas.height / rows;
    const sampleX = Math.floor((col + 0.5) * cellW);
    // Sample upper-middle cell fill (25% height) so centered label text never skews RGB.
    const sampleY = Math.floor((row + 0.25) * cellH);

    const startTime = performance.now();
    let sawGray = false;
    let frames = 0;

    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const GRAY = [148, 163, 184];
    const GREEN = [22, 163, 74];

    function sampleFrame() {
      frames += 1;
      const nowPerf = performance.now();
      const data = ctx.getImageData(sampleX, sampleY, 1, 1).data;
      const rgb = [data[0], data[1], data[2]];
      const isGray = dist(rgb, GRAY) <= 35;
      const pixelIsGreen = dist(rgb, GREEN) <= 45;
      const isGreen = pixelIsGreen;

      if (isGray && !sawGray) {
        sawGray = true;
        window.__rafObserverArmed = true;
      }

      if (isGreen && sawGray) {
        resolve({
          ok: true,
          transitioned: true,
          sawGray,
          framesPolled: frames,
          elapsedMs: Math.round(performance.now() - startTime),
          tDetectedPerfMs: nowPerf,
          samplePixel: { x: sampleX, y: sampleY, rgb },
        });
        return;
      }

      if (nowPerf - startTime >= timeoutMs) {
        resolve({
          ok: false,
          transitioned: false,
          sawGray,
          framesPolled: frames,
          elapsedMs: Math.round(nowPerf - startTime),
          tDetectedPerfMs: null,
          samplePixel: { x: sampleX, y: sampleY, rgb },
          reason: sawGray
            ? 'Timeout waiting for gray->active transition.'
            : 'Cell never observed in gray inactive state before timeout.',
        });
        return;
      }

      window.requestAnimationFrame(sampleFrame);
    }

    window.requestAnimationFrame(sampleFrame);
  });
}
"""
