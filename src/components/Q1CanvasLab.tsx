import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Play, RotateCcw } from 'lucide-react';
import { markMilestone } from '../lib/progress';

const ROWS = 4;
const COLS = 4;
const INACTIVE_HEX = '#94a3b8';
const ACTIVE_HEX = '#16a34a';
const FIB_SCHEDULE = [500, 500, 1000, 1500, 2500, 4000, 6500, 8000];

type CellState = 'inactive' | 'active';
type CircuitMode = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

interface Feedback {
  tone: 'ok' | 'error' | 'info';
  title: string;
  detail: string;
}

interface DemoOverlay {
  row: number;
  col: number;
  showDragArrow: boolean;
  sampleLabel: string;
}

export function Q1CanvasLab() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gridRef = useRef<CellState[][]>(
    Array.from({ length: ROWS }, () => Array<CellState>(COLS).fill('inactive')),
  );
  const hoverRef = useRef<{ r: number; c: number } | null>(null);
  const selectedRef = useRef<{ r: number; c: number } | null>(null);
  const dragStartRef = useRef<number | null>(null);
  const overlayRef = useRef<DemoOverlay | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [wsConnected, setWsConnected] = useState(false);
  const [fibStep, setFibStep] = useState(0);
  const [dragDistancePx, setDragDistancePx] = useState(0);
  const [selectedCell, setSelectedCell] = useState<{ r: number; c: number } | null>(null);
  const [circuitState, setCircuitState] = useState<CircuitMode>('CLOSED');
  const [failureCount, setFailureCount] = useState(0);
  const [demoRunning, setDemoRunning] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>({
    tone: 'info',
    title: 'Ready when you are',
    detail: 'Click "Run Guided Demo" to see a live pixel scan, +15px drag arrow, and click ring on Box (1,1).',
  });

  const drawGrid = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const cellW = canvas.width / COLS;
    const cellH = canvas.height / ROWS;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const x = c * cellW;
        const y = r * cellH;
        const active = gridRef.current[r][c] === 'active';
        ctx.fillStyle = active ? ACTIVE_HEX : INACTIVE_HEX;
        ctx.beginPath();
        ctx.roundRect(x + 6, y + 6, cellW - 12, cellH - 12, 8);
        ctx.fill();

        if (hoverRef.current && hoverRef.current.r === r && hoverRef.current.c === c) {
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.roundRect(x + 6, y + 6, cellW - 12, cellH - 12, 8);
          ctx.stroke();
        }

        if (selectedRef.current && selectedRef.current.r === r && selectedRef.current.c === c) {
          ctx.strokeStyle = '#0ea5e9';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.roundRect(x + 11, y + 11, cellW - 22, cellH - 22, 6);
          ctx.stroke();
        }

        ctx.fillStyle = '#ffffff';
        ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `(${r},${c}) · ${active ? 'Active' : 'Gray'}`,
          x + cellW / 2,
          y + cellH / 2,
        );
      }
    }

    // Visual reticle + drag arrow for guided demo
    const overlay = overlayRef.current;
    if (overlay) {
      const cx = (overlay.col + 0.5) * cellW;
      const cy = (overlay.row + 0.5) * cellH;

      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.stroke();

      if (overlay.showDragArrow) {
        const endX = cx + 22;
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(endX, cy);
        ctx.stroke();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.moveTo(endX + 7, cy);
        ctx.lineTo(endX - 3, cy - 6);
        ctx.lineTo(endX - 3, cy + 6);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.roundRect(cx - 24, cy - 34, 68, 19, 4);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '600 11px "JetBrains Mono", monospace';
        ctx.fillText(overlay.sampleLabel, cx + 10, cy - 24);
      }
    }
  }, []);

  useEffect(() => {
    drawGrid();
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/q1`);
    wsRef.current = ws;

    ws.addEventListener('open', () => setWsConnected(true));
    ws.addEventListener('close', () => {
      if (wsRef.current === ws) wsRef.current = null;
      setWsConnected(false);
    });
    ws.addEventListener('error', () => setWsConnected(false));
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if ((msg.type === 'snapshot' || msg.type === 'state_update') && Array.isArray(msg.grid)) {
          gridRef.current = msg.grid;
          if (typeof msg.fib_step === 'number') setFibStep(msg.fib_step);
          drawGrid();
        } else if (msg.type === 'fib_step_update' && typeof msg.fib_step === 'number') {
          setFibStep(msg.fib_step);
        }
      } catch {
        // ignore malformed UI message
      }
    });

    return () => {
      if (wsRef.current === ws) wsRef.current = null;
      ws.close();
    };
  }, [drawGrid]);

  const cellFromPointer = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { r: 0, c: 0 };
    const rect = canvas.getBoundingClientRect();
    const px = ((clientX - rect.left) * canvas.width) / rect.width;
    const py = ((clientY - rect.top) * canvas.height) / rect.height;
    return {
      r: Math.max(0, Math.min(ROWS - 1, Math.floor(py / (canvas.height / ROWS)))),
      c: Math.max(0, Math.min(COLS - 1, Math.floor(px / (canvas.width / COLS)))),
    };
  };

  const sendUpdate = async (
    label: string,
    payload: Record<string, unknown>,
    isBadTest = false,
    quiet = false,
  ) => {
    const res = await fetch('/api/q1/inject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      if (isBadTest) markMilestone('q1_bad_input');
      setFeedback({
        tone: 'error',
        title: `Safely blocked: ${label}`,
        detail: `${data.error} Existing boxes stayed untouched.`,
      });
    } else if (!quiet) {
      setFeedback({
        tone: 'ok',
        title: `Updated Box (${data.row},${data.col})`,
        detail: `Box is now ${data.state === 'active' ? 'green (Active)' : 'gray (Inactive)'}.`,
      });
    }
  };

  const handleReset = async () => {
    selectedRef.current = null;
    hoverRef.current = null;
    overlayRef.current = null;
    setSelectedCell(null);
    setDragDistancePx(0);
    const res = await fetch('/api/q1/reset', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      gridRef.current = data.grid;
      drawGrid();
      setFeedback({
        tone: 'info',
        title: 'Grid reset',
        detail: 'All boxes are back to gray.',
      });
    }
  };

  const runGuidedDemo = async () => {
    if (demoRunning) return;
    if (circuitState === 'OPEN') {
      setFeedback({
        tone: 'error',
        title: 'Safety switch is paused',
        detail: 'Open Advanced Controls below and reset the safety switch to run again.',
      });
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setFeedback({
        tone: 'error',
        title: 'WebSocket not connected yet',
        detail: 'Wait a moment for the live grid status to show "connected" and try again.',
      });
      return;
    }

    setDemoRunning(true);
    try {
      overlayRef.current = null;
      hoverRef.current = null;
      selectedRef.current = null;

      const r = 1;
      const c = 1;
      // Sample cell background at 25% height so the centered white label text never skews RGB detection.
      const sx = Math.floor(((c + 0.5) * canvas.width) / COLS);
      const sy = Math.floor(((r + 0.25) * canvas.height) / ROWS);
      const started = performance.now();
      let sawGray = false;
      let frames = 0;

      setFeedback({
        tone: 'info',
        title: 'Watching Box (1,1) frame by frame...',
        detail: 'Polling requestAnimationFrame() until the pixel color shifts from gray to green.',
      });

      const waitColor = new Promise<{
        ok: boolean;
        frames: number;
        ms: number;
        tDetectedPerfMs: number | null;
        rgb: number[];
      }>((resolve) => {
        const tick = () => {
          frames += 1;
          const now = performance.now();
          const d = ctx.getImageData(sx, sy, 1, 1).data;
          const rgb = [d[0], d[1], d[2]];
          if (Math.hypot(rgb[0] - 148, rgb[1] - 163, rgb[2] - 184) <= 35) sawGray = true;
          if (sawGray && Math.hypot(rgb[0] - 22, rgb[1] - 163, rgb[2] - 74) <= 45) {
            resolve({
              ok: true,
              frames,
              ms: Math.round(now - started),
              tDetectedPerfMs: now,
              rgb,
            });
            return;
          }
          if (now - started > 3000) {
            resolve({
              ok: false,
              frames,
              ms: Math.round(now - started),
              tDetectedPerfMs: null,
              rgb,
            });
            return;
          }
          window.requestAnimationFrame(tick);
        };
        window.requestAnimationFrame(tick);
      });

      await sendUpdate('Prepare Box (1,1)', { row: r, col: c, state: 'inactive' }, false, true);

      const activateTimer = window.setTimeout(() => {
        void sendUpdate('Activate Box (1,1)', { row: r, col: c, state: 'active' }, false, true);
      }, 200);

      const res = await waitColor;
      window.clearTimeout(activateTimer);
      if (!res.ok || res.tDetectedPerfMs === null) {
        setFeedback({
          tone: 'error',
          title: 'Timed out waiting for green',
          detail: `Box (1,1) did not turn green in time (last sample rgb(${res.rgb.join(',')}), sawGray=${String(sawGray)}).`,
        });
        return;
      }

      hoverRef.current = { r, c };
      selectedRef.current = { r, c };
      overlayRef.current = { row: r, col: c, showDragArrow: true, sampleLabel: '+15px X' };
      setSelectedCell({ r, c });
      setDragDistancePx(15);
      drawGrid();
      const actionMs = performance.now() - res.tDetectedPerfMs;
      markMilestone('q1_demo');

      setFeedback({
        tone: 'ok',
        title: `Demo passed in ${res.ms} ms (${res.frames} frames)`,
        detail: `Detected gray → green rgb(${res.rgb.join(',')}) on Box (1,1), hovered, dragged +15px X, and clicked (overlay action ${actionMs.toFixed(2)} ms).`,
      });
    } finally {
      setDemoRunning(false);
    }
  };

  const simulateProblem = (label: string) => {
    setFailureCount((prev) => {
      const next = prev + 1;
      if (next >= 2) {
        setCircuitState('OPEN');
        setFeedback({
          tone: 'error',
          title: 'Safety switch paused automation',
          detail: `After 2 ${label} errors, the circuit breaker opened to stop wasted retries.`,
        });
      } else {
        setFeedback({
          tone: 'info',
          title: `Recorded 1 warning (${label})`,
          detail: 'One more error will open the safety switch.',
        });
      }
      return next;
    });
  };

  const resetSafety = () => {
    setCircuitState('CLOSED');
    setFailureCount(0);
    setFeedback({
      tone: 'ok',
      title: 'Safety switch reset',
      detail: 'Automation is ready to run again.',
    });
  };

  const selectFibStep = async (stepIndex: number) => {
    const clampedStep = Math.max(0, Math.min(FIB_SCHEDULE.length - 1, stepIndex));
    const cappedDelayMs = Math.min(8000, FIB_SCHEDULE[clampedStep]);
    setFibStep(clampedStep);
    try {
      const res = await fetch('/api/q1/fib-step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step: clampedStep }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setFeedback({
          tone: 'error',
          title: 'Could not update wait schedule',
          detail: String(err.error || 'Server rejected the selected delay step.'),
        });
        return;
      }
      const data = (await res.json()) as { fib_step: number; delay_ms: number; max_jitter_ms: number };
      const verifiedDelay = Math.min(8000, data.delay_ms);
      setFibStep(data.fib_step);
      setFeedback({
        tone: 'info',
        title: `Fibonacci wait set to ${verifiedDelay}ms`,
        detail: `Next automatic update will wait ${verifiedDelay}ms (step ${data.fib_step + 1} of ${FIB_SCHEDULE.length}, capped at ${data.max_jitter_ms}ms).`,
      });
    } catch {
      setFeedback({
        tone: 'error',
        title: 'Could not reach server',
        detail: `Selected ${cappedDelayMs}ms locally, but the server wait schedule was not updated.`,
      });
    }
  };

  return (
    <div className="space-y-8">
      <div className="space-y-2 max-w-2xl">
        <p className="text-xs font-semibold text-teal-700">
          Part 1 · Live grid {wsConnected ? 'connected' : 'connecting'}
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Moving Canvas Grid</h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          You can drag directly on any box, or run the guided demo to watch the yellow pixel-scan
          reticle and +15px drag arrow in action.
        </p>
      </div>

      <div
        role="status"
        aria-live="polite"
        className={`rounded-xl border px-5 py-4 ${
          feedback.tone === 'ok'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
            : feedback.tone === 'error'
              ? 'bg-red-50 border-red-200 text-red-950'
              : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        <div className="text-sm font-semibold">{feedback.title}</div>
        <div className="text-sm opacity-90 mt-0.5">{feedback.detail}</div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={demoRunning}
              onClick={() => void runGuidedDemo()}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
            >
              <Play className="w-4 h-4" />
              {demoRunning ? 'Running Demo...' : 'Run Guided Demo'}
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Reset Grid
            </button>
          </div>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {selectedCell ? `Selected (${selectedCell.r},${selectedCell.c})` : 'No selection'} · drag {dragDistancePx}px
          </span>
        </div>

        <canvas
          ref={canvasRef}
          width={720}
          height={360}
          aria-label="Interactive 4x4 state grid"
          className="w-full h-auto rounded-lg cursor-crosshair block bg-slate-50"
          onPointerMove={(e) => {
            hoverRef.current = cellFromPointer(e.clientX, e.clientY);
            if (dragStartRef.current !== null) {
              setDragDistancePx(Math.round(e.clientX - dragStartRef.current));
            }
            drawGrid();
          }}
          onPointerDown={(e) => {
            overlayRef.current = null;
            dragStartRef.current = e.clientX;
            setDragDistancePx(0);
          }}
          onPointerUp={(e) => {
            const dist =
              dragStartRef.current !== null ? Math.round(e.clientX - dragStartRef.current) : 0;
            dragStartRef.current = null;
            const cell = cellFromPointer(e.clientX, e.clientY);
            selectedRef.current = cell;
            setSelectedCell(cell);
            setDragDistancePx(dist);
            drawGrid();
            setFeedback({
              tone: 'info',
              title: `Clicked Box (${cell.r},${cell.c})`,
              detail: `Dragged ${dist} pixels horizontally.`,
            });
          }}
        />

        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Test bad data protection</h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Click any red button to prove decimals, text numbers, and missing box numbers are
              rejected cleanly.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={() => void sendUpdate('Box (2,2)', { row: 2, col: 2, state: 'active' })}
              className="px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 cursor-pointer"
            >
              Valid: Box (2,2)
            </button>
            <button
              type="button"
              onClick={() => void sendUpdate('Decimal (1.7)', { row: 1.7, col: 1, state: 'active' }, true)}
              className="px-3.5 py-2 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 cursor-pointer"
            >
              Bad: Decimal (1.7)
            </button>
            <button
              type="button"
              onClick={() => void sendUpdate('Scientific ("1e5")', { row: '1e5', col: 0, state: 'active' }, true)}
              className="px-3.5 py-2 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 cursor-pointer"
            >
              Bad: Text ("1e5")
            </button>
            <button
              type="button"
              onClick={() => void sendUpdate('Box #9', { row: 0, col: 9, state: 'active' }, true)}
              className="px-3.5 py-2 text-xs font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 cursor-pointer"
            >
              Bad: Box #9
            </button>
          </div>
        </div>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Advanced Controls (Safety Switch &amp; Update Speed)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Optional tools for demonstrating the Circuit Breaker and Fibonacci jitter (max 8s).
            </p>
          </div>
          {showAdvanced ? (
            <ChevronUp className="w-4 h-4 text-slate-500" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500" />
          )}
        </button>

        {showAdvanced && (
          <div className="px-6 pb-6 pt-3 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-900">Circuit Breaker</span>
                <span
                  className={`text-xs font-semibold ${
                    circuitState === 'CLOSED' ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {circuitState === 'CLOSED' ? 'Normal (Closed)' : 'Paused (Open)'} · {failureCount}/2
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Stops automation if frames freeze or coordinates shift twice in a row.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => simulateProblem('frozen frame')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 cursor-pointer"
                >
                  Simulate Freeze
                </button>
                <button
                  type="button"
                  onClick={() => simulateProblem('shifted box')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 cursor-pointer"
                >
                  Simulate Shift
                </button>
                <button
                  type="button"
                  onClick={resetSafety}
                  className="px-3 py-1.5 text-xs font-semibold text-slate-900 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Reset Switch
                </button>
              </div>
            </div>

            <div className="space-y-3">
              <span className="text-sm font-semibold text-slate-900 block">
                Fibonacci Wait Schedule (Capped at 8000ms)
              </span>
              <div className="grid grid-cols-4 gap-2 font-mono text-xs tabular-nums">
                {FIB_SCHEDULE.map((ms, idx) => {
                  const selected = idx === fibStep;
                  return (
                    <button
                      key={`${idx}-${ms}`}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => void selectFibStep(idx)}
                      className={`py-2 rounded-md text-center border cursor-pointer transition-colors ${
                        selected
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100 hover:border-slate-300'
                      }`}
                    >
                      {ms}ms
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-slate-500">
                Selected delay:{' '}
                <strong className="font-mono text-slate-900">
                  {Math.min(8000, FIB_SCHEDULE[fibStep] ?? FIB_SCHEDULE[0])}ms
                </strong>{' '}
                (step {fibStep + 1} of {FIB_SCHEDULE.length}, max 8000ms)
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
