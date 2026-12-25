import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ASSIGNMENT_ROOT = path.resolve(__dirname, 'FrugalTesting_Assignment');
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// ---------------------------------------------------------------------------
// Q2: HMAC-SHA512 Replay Protection Store (in-memory mirror of Q2 main.py)
// ---------------------------------------------------------------------------
const Q2_SECRET =
  (process.env.Q2_HMAC_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const TIMESTAMP_WINDOW_SECONDS = 60;

interface TxRecord {
  transaction_id: string;
  amount: number;
  currency: 'USD' | 'EUR' | 'INR' | 'GBP';
  recipient: string;
  memo: string;
  status: 'PENDING' | 'AUTHORIZED' | 'SETTLED' | 'CANCELLED';
  challenge_token: string;
  issued_at: number;
  updated_at: number | null;
  update_count: number;
}

interface SecurityAlertRecord {
  alert_id: number;
  event_type: string;
  severity: 'MEDIUM' | 'HIGH' | 'CRITICAL';
  transaction_id: string | null;
  nonce: string | null;
  detail: string;
  created_at: number;
}

const transactions = new Map<string, TxRecord>();
const usedNonces = new Map<string, { transaction_id: string; seen_at: number }>();
const securityAlerts: SecurityAlertRecord[] = [];
let nextAlertId = 1;

interface TransactionUpdate {
  amount: number;
  currency: TxRecord['currency'];
  recipient: string;
  memo: string;
  status: TxRecord['status'];
}

interface ReplayOutcome {
  accepted: boolean;
  httpStatus?: number;
  eventType?: string;
  detail?: string;
}

/**
 * Atomically (within this single Node.js process) checks and consumes a nonce,
 * rejects a second transaction update, and applies the first valid update.
 * Keep this function synchronous: do not add await calls inside it.
 */
function consumeReplayAtomically(
  tx: TxRecord,
  nonce: string,
  update: TransactionUpdate,
): ReplayOutcome {
  if (usedNonces.has(nonce)) {
    return {
      accepted: false,
      httpStatus: 409,
      eventType: 'REPLAY_DUPLICATE_NONCE',
      detail: 'Replay detected: nonce has already been used.',
    };
  }

  if (tx.update_count > 0) {
    return {
      accepted: false,
      httpStatus: 409,
      eventType: 'REPLAY_DUPLICATE_TRANSACTION_UPDATE',
      detail: 'Replay detected: transaction has already been updated.',
    };
  }

  const now = Math.floor(Date.now() / 1000);
  usedNonces.set(nonce, { transaction_id: tx.transaction_id, seen_at: now });
  tx.amount = update.amount;
  tx.currency = update.currency;
  tx.recipient = update.recipient;
  tx.memo = update.memo;
  tx.status = update.status;
  tx.updated_at = now;
  tx.update_count += 1;

  return { accepted: true };
}

const ISO_MICROSECOND_TZ_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}(?:Z|[+-]\d{2}:\d{2})$/;

function generateLocalizedTimestampIso(): string {
  const now = new Date();
  const base = now.toISOString(); // e.g. 2026-12-24T06:53:31.924Z
  const micros = `${String(now.getMilliseconds()).padStart(3, '0')}${String(
    process.hrtime.bigint() % 1000n,
  ).padStart(3, '0')}`;
  return `${base.slice(0, 19)}.${micros}+00:00`;
}

function generateSaltSequence(step = 1): string {
  return `${step}:${crypto.randomBytes(16).toString('hex')}`;
}

function validateLocalizedTimestamp(ts: string): { ok: boolean; reason: string } {
  const trimmed = ts.trim();
  if (!ISO_MICROSECOND_TZ_RE.test(trimmed)) {
    return {
      ok: false,
      reason: 'Timestamp must be localized ISO-8601 with 6-digit microseconds and timezone offset.',
    };
  }
  const normalized = trimmed.endsWith('Z') ? `${trimmed.slice(0, -1)}+00:00` : trimmed;
  const parsedMs = Date.parse(normalized);
  if (!Number.isFinite(parsedMs)) {
    return { ok: false, reason: 'Timestamp could not be parsed as ISO-8601.' };
  }
  const deltaSec = (Date.now() - parsedMs) / 1000;
  if (deltaSec > TIMESTAMP_WINDOW_SECONDS) {
    return {
      ok: false,
      reason: `Timestamp expired (${deltaSec.toFixed(3)}s old; max allowed ${TIMESTAMP_WINDOW_SECONDS}s).`,
    };
  }
  if (deltaSec < -TIMESTAMP_WINDOW_SECONDS) {
    return {
      ok: false,
      reason: `Timestamp too far in the future (${(-deltaSec).toFixed(3)}s ahead; max allowed ${TIMESTAMP_WINDOW_SECONDS}s).`,
    };
  }
  return { ok: true, reason: 'ok' };
}

function buildCanonicalBytes(
  method: string,
  reqPath: string,
  rawBody: Buffer,
  timestamp: string,
  challengeToken: string,
  saltSequence: string,
  nonce: string,
): Buffer {
  return Buffer.concat([
    Buffer.from(`${method.trim().toUpperCase()}\n${reqPath.trim()}\n`, 'utf8'),
    rawBody,
    Buffer.from(
      `\n${timestamp.trim()}\n${challengeToken.trim()}\n${saltSequence.trim()}\n${nonce.trim()}`,
      'utf8',
    ),
  ]);
}

function computeHmacSha512Raw(
  secret: string,
  method: string,
  reqPath: string,
  rawBody: Buffer,
  timestamp: string,
  challengeToken: string,
  saltSequence: string,
  nonce: string,
): { canonicalPreview: string; signature: string } {
  const message = buildCanonicalBytes(
    method,
    reqPath,
    rawBody,
    timestamp,
    challengeToken,
    saltSequence,
    nonce,
  );
  const signature = crypto.createHmac('sha512', secret).update(message).digest('hex');
  return { canonicalPreview: message.toString('utf8'), signature };
}

function verifyHmacSha512RawConstantTime(
  secret: string,
  method: string,
  reqPath: string,
  rawBody: Buffer,
  timestamp: string,
  challengeToken: string,
  saltSequence: string,
  nonce: string,
  providedSignature: string,
): boolean {
  const { signature: expected } = computeHmacSha512Raw(
    secret,
    method,
    reqPath,
    rawBody,
    timestamp,
    challengeToken,
    saltSequence,
    nonce,
  );
  const a = Buffer.from(expected.toLowerCase(), 'utf8');
  const b = Buffer.from(providedSignature.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function addSecurityAlert(
  event_type: string,
  severity: 'MEDIUM' | 'HIGH' | 'CRITICAL',
  detail: string,
  transaction_id: string | null = null,
  nonce: string | null = null,
): SecurityAlertRecord {
  const entry: SecurityAlertRecord = {
    alert_id: nextAlertId++,
    event_type,
    severity,
    transaction_id,
    nonce,
    detail,
    created_at: Math.floor(Date.now() / 1000),
  };
  securityAlerts.unshift(entry);
  if (securityAlerts.length > 100) {
    securityAlerts.length = 100;
  }
  return entry;
}

function isAllowedCurrency(v: unknown): v is 'USD' | 'EUR' | 'INR' | 'GBP' {
  return v === 'USD' || v === 'EUR' || v === 'INR' || v === 'GBP';
}

function isAllowedStatus(v: unknown): v is 'AUTHORIZED' | 'SETTLED' | 'CANCELLED' {
  return v === 'AUTHORIZED' || v === 'SETTLED' || v === 'CANCELLED';
}

// ---------------------------------------------------------------------------
// Q1: Canvas Grid State + Fibonacci Jitter RFC 6455 WebSocket Hub
// ---------------------------------------------------------------------------
const GRID_ROWS = 4;
const GRID_COLS = 4;
const MAX_JITTER_MS = 8000;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

type CellState = 'inactive' | 'active';
let q1Grid: CellState[][] = Array.from({ length: GRID_ROWS }, () =>
  Array<CellState>(GRID_COLS).fill('inactive'),
);
let q1Sequence = 0;
let q1FibStep = 0;
let q1AutoTimer: NodeJS.Timeout | null = null;
let q1AutoIdx = 0;
const q1Targets: Array<[number, number]> = [
  [1, 1],
  [2, 2],
  [0, 3],
  [3, 0],
];
const wsClients = new Set<Duplex>();

function fibonacciDelayMs(step: number, baseMs = 250, capMs = MAX_JITTER_MS): number {
  let a = 1;
  let b = 1;
  for (let i = 0; i < step; i++) {
    const next = a + b;
    a = b;
    b = next;
  }
  return Math.max(0, Math.min(capMs, a * baseMs));
}

function validateGridIndex(value: unknown, field: string, upper: number): number {
  if (typeof value === 'boolean') {
    throw new Error(`Field '${field}' must be an integer, not boolean.`);
  }
  if (typeof value === 'string') {
    if (value.includes('.') || /e/i.test(value)) {
      throw new Error(`Field '${field}' rejected fractional/scientific string (${value}).`);
    }
    if (!/^[0-9]+$/.test(value.trim())) {
      throw new Error(`Field '${field}' must be a non-negative integer string (${value}).`);
    }
    const parsed = Number.parseInt(value.trim(), 10);
    if (parsed < 0 || parsed >= upper) {
      throw new Error(`Field '${field}' value ${parsed} out of bounds [0, ${upper - 1}].`);
    }
    return parsed;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Field '${field}' must be a finite integer (got ${String(value)}).`);
  }
  if (!Number.isInteger(value)) {
    throw new Error(`Field '${field}' rejected fractional value (${String(value)}).`);
  }
  if (value < 0 || value >= upper) {
    throw new Error(`Field '${field}' value ${value} out of bounds [0, ${upper - 1}].`);
  }
  return value;
}

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function broadcastQ1(message: Record<string, unknown>): void {
  const frame = encodeWsTextFrame(JSON.stringify(message));
  for (const socket of Array.from(wsClients)) {
    if (socket.destroyed || !socket.writable) {
      wsClients.delete(socket);
      continue;
    }
    try {
      socket.write(frame);
    } catch {
      wsClients.delete(socket);
    }
  }
}

function scheduleNextQ1Broadcast(): void {
  if (q1AutoTimer) {
    clearTimeout(q1AutoTimer);
  }
  const delayMs = fibonacciDelayMs(q1FibStep, 500, MAX_JITTER_MS);
  q1AutoTimer = setTimeout(() => {
    if (wsClients.size > 0) {
      const [r, c] = q1Targets[q1AutoIdx % q1Targets.length];
      const nextState: CellState = q1Grid[r][c] === 'inactive' ? 'active' : 'inactive';
      q1Grid[r][c] = nextState;
      q1Sequence += 1;
      broadcastQ1({
        type: 'state_update',
        sequence: q1Sequence,
        row: r,
        col: c,
        state: nextState,
        grid: q1Grid,
        delay_ms: delayMs,
        fib_step: q1FibStep,
        timestamp: Date.now(),
      });
      q1FibStep = (q1FibStep + 1) % 8;
      q1AutoIdx += 1;
    }
    scheduleNextQ1Broadcast();
  }, delayMs);
}

// ---------------------------------------------------------------------------
// File Explorer Helpers (strictly confined inside FrugalTesting_Assignment)
// ---------------------------------------------------------------------------
function listAssignmentFiles(dir: string): Array<{ path: string; size: number }> {
  const results: Array<{ path: string; size: number }> = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '__pycache__' || entry.name.endsWith('.pyc')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listAssignmentFiles(full));
    } else if (entry.isFile()) {
      const rel = path.relative(ASSIGNMENT_ROOT, full).replace(/\\/g, '/');
      results.push({ path: rel, size: fs.statSync(full).size });
    }
  }
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------------------
// Express App & API Routes
// ---------------------------------------------------------------------------
interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

const app = express();
app.use(
  express.json({
    limit: '256kb',
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = Buffer.from(buf);
    },
  }),
);

// Q1 HTTP routes
app.get('/api/q1/state', (_req: Request, res: Response) => {
  res.json({
    rows: GRID_ROWS,
    cols: GRID_COLS,
    grid: q1Grid,
    sequence: q1Sequence,
    fib_step: q1FibStep,
    max_jitter_ms: MAX_JITTER_MS,
    connected_clients: wsClients.size,
  });
});

app.post('/api/q1/inject', (req: Request, res: Response) => {
  try {
    const body = req.body as Record<string, unknown>;
    const row = validateGridIndex(body?.row, 'row', GRID_ROWS);
    const col = validateGridIndex(body?.col, 'col', GRID_COLS);
    if (body?.state !== 'active' && body?.state !== 'inactive') {
      throw new Error(`Field 'state' must be 'active' or 'inactive' (got ${String(body?.state)}).`);
    }
    q1Grid[row][col] = body.state;
    q1Sequence += 1;
    const update = {
      type: 'state_update',
      sequence: q1Sequence,
      row,
      col,
      state: body.state,
      grid: q1Grid,
      delay_ms: 0,
      fib_step: q1FibStep,
      timestamp: Date.now(),
    };
    broadcastQ1(update);
    res.json({ accepted: true, ...update });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid payload';
    broadcastQ1({ type: 'error', error: detail, timestamp: Date.now() });
    res.status(400).json({ accepted: false, error: detail, grid: q1Grid });
  }
});

app.post('/api/q1/fib-step', (req: Request, res: Response) => {
  try {
    const body = req.body as Record<string, unknown>;
    const step = validateGridIndex(body?.step, 'step', 8);
    q1FibStep = step;
    const delayMs = fibonacciDelayMs(q1FibStep, 500, MAX_JITTER_MS);
    scheduleNextQ1Broadcast();
    broadcastQ1({
      type: 'fib_step_update',
      fib_step: q1FibStep,
      delay_ms: delayMs,
      max_jitter_ms: MAX_JITTER_MS,
      timestamp: Date.now(),
    });
    res.json({
      ok: true,
      fib_step: q1FibStep,
      delay_ms: delayMs,
      max_jitter_ms: MAX_JITTER_MS,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid step';
    res.status(400).json({ ok: false, error: detail });
  }
});

app.post('/api/q1/reset', (_req: Request, res: Response) => {
  q1Grid = Array.from({ length: GRID_ROWS }, () => Array<CellState>(GRID_COLS).fill('inactive'));
  q1FibStep = 0;
  q1Sequence += 1;
  broadcastQ1({
    type: 'snapshot',
    sequence: q1Sequence,
    rows: GRID_ROWS,
    cols: GRID_COLS,
    grid: q1Grid,
    max_jitter_ms: MAX_JITTER_MS,
    timestamp: Date.now(),
  });
  res.json({ ok: true, grid: q1Grid, sequence: q1Sequence });
});

// Q2 HTTP routes
app.post('/api/q2/transactions', (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const amount = Number(body.amount);
  const currency = isAllowedCurrency(body.currency) ? body.currency : 'USD';
  const recipient = typeof body.recipient === 'string' ? body.recipient.trim() : '';
  const memo = typeof body.memo === 'string' ? body.memo.trim().slice(0, 240) : '';
  const customId =
    typeof body.transaction_id === 'string' && body.transaction_id.trim().length > 0
      ? body.transaction_id.trim().slice(0, 80)
      : null;

  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
    res.status(400).json({ detail: 'Amount must be a finite number between 0.01 and 1,000,000.' });
    return;
  }
  if (recipient.length < 2) {
    res.status(400).json({ detail: 'Recipient must be at least 2 characters.' });
    return;
  }

  const txId = customId || `tx_${crypto.randomBytes(12).toString('hex')}`;
  if (transactions.has(txId)) {
    addSecurityAlert(
      'DUPLICATE_TRANSACTION_ID',
      'MEDIUM',
      `Duplicate transaction_id '${txId}' rejected on POST.`,
      txId,
    );
    res.status(409).json({ detail: `Transaction ID '${txId}' already exists.` });
    return;
  }

  const challengeToken = crypto.randomBytes(24).toString('hex');
  const issuedAt = Math.floor(Date.now() / 1000);
  const issuedAtIso = generateLocalizedTimestampIso();
  const record: TxRecord = {
    transaction_id: txId,
    amount: Math.round(amount * 100) / 100,
    currency,
    recipient: recipient.slice(0, 120),
    memo,
    status: 'PENDING',
    challenge_token: challengeToken,
    issued_at: issuedAt,
    updated_at: null,
    update_count: 0,
  };
  transactions.set(txId, record);

  res.setHeader('X-Transaction-Id', txId);
  res.setHeader('X-Challenge-Token', challengeToken);
  res.setHeader('X-Timestamp', issuedAtIso);
  res.status(201).json({
    ...record,
    timestamp: issuedAtIso,
    signature_format:
      'HMAC-SHA512(METHOD\\nPATH\\nRAW_BODY_BYTES\\nISO_MICROSECOND_TS\\nCHALLENGE_TOKEN\\nSALT_SEQUENCE\\nNONCE)',
  });
});

// Server-side helper so the interactive lab can generate real signed headers
// without exposing the server-side Q2_HMAC_SECRET to the browser.
app.post('/api/q2/sign-demo', (req: Request, res: Response) => {
  const {
    transaction_id,
    body,
    timestamp_offset_seconds = 0,
    use_wrong_secret = false,
    reuse_nonce,
  } = (req.body || {}) as {
    transaction_id?: string;
    body?: Record<string, unknown>;
    timestamp_offset_seconds?: number;
    use_wrong_secret?: boolean;
    reuse_nonce?: string;
  };

  if (!transaction_id || !body || typeof body !== 'object') {
    res.status(400).json({ detail: 'transaction_id and body are required.' });
    return;
  }
  const tx = transactions.get(transaction_id);
  if (!tx) {
    res.status(404).json({ detail: `Transaction '${transaction_id}' not found.` });
    return;
  }

  const normalizedBody = {
    amount: Math.round(Number(body.amount) * 100) / 100,
    currency: isAllowedCurrency(body.currency) ? body.currency : tx.currency,
    recipient: String(body.recipient || tx.recipient),
    memo: String(body.memo ?? tx.memo),
    status: isAllowedStatus(body.status) ? body.status : 'AUTHORIZED',
  };
  const offset = Number.isFinite(Number(timestamp_offset_seconds))
    ? Number(timestamp_offset_seconds)
    : 0;
  const shifted = new Date(Date.now() + Math.trunc(offset) * 1000);
  const micros = `${String(shifted.getMilliseconds()).padStart(3, '0')}${String(
    process.hrtime.bigint() % 1000n,
  ).padStart(3, '0')}`;
  const timestamp = `${shifted.toISOString().slice(0, 19)}.${micros}+00:00`;
  const salt = generateSaltSequence(1);
  const nonce =
    typeof reuse_nonce === 'string' && reuse_nonce.trim()
      ? reuse_nonce.trim()
      : crypto.randomBytes(16).toString('hex');
  const rawBodyText = JSON.stringify(normalizedBody);
  const reqPath = `/api/q2/transactions/${encodeURIComponent(transaction_id)}`;
  const signingKey = use_wrong_secret ? 'invalid-demo-key-mismatch' : Q2_SECRET;
  const { canonicalPreview, signature } = computeHmacSha512Raw(
    signingKey,
    'PUT',
    reqPath,
    Buffer.from(rawBodyText, 'utf8'),
    timestamp,
    tx.challenge_token,
    salt,
    nonce,
  );

  res.json({
    canonical_preview: canonicalPreview,
    body: normalizedBody,
    raw_body_text: rawBodyText,
    headers: {
      'X-Signature': signature,
      'X-Timestamp': timestamp,
      'X-Challenge-Token': tx.challenge_token,
      'X-Salt': salt,
      'X-Nonce': nonce,
    },
  });
});

app.put('/api/q2/transactions/:txId', (req: Request, res: Response) => {
  const txId = String(req.params.txId);
  const sig = String(req.header('X-Signature') || '').trim();
  const ts = String(req.header('X-Timestamp') || '').trim();
  const ch = String(req.header('X-Challenge-Token') || '').trim();
  const salt = String(req.header('X-Salt') || '').trim();
  const nonce = String(req.header('X-Nonce') || '').trim();

  const missing: string[] = [];
  if (!sig) missing.push('X-Signature');
  if (!ts) missing.push('X-Timestamp');
  if (!ch) missing.push('X-Challenge-Token');
  if (!salt) missing.push('X-Salt');
  if (!nonce) missing.push('X-Nonce');
  if (missing.length > 0) {
    res.status(400).json({ detail: `Missing required authentication header(s): ${missing.join(', ')}` });
    return;
  }

  const tx = transactions.get(txId);
  if (!tx) {
    res.status(404).json({ detail: `Transaction '${txId}' not found.` });
    return;
  }

  const tsCheck = validateLocalizedTimestamp(ts);
  if (!tsCheck.ok) {
    addSecurityAlert('EXPIRED_OR_INVALID_TIMESTAMP', 'HIGH', tsCheck.reason, txId, nonce);
    res.status(401).json({ detail: tsCheck.reason });
    return;
  }
  if (ch !== tx.challenge_token) {
    addSecurityAlert(
      'INVALID_CHALLENGE_TOKEN',
      'HIGH',
      'Provided X-Challenge-Token does not match server-issued challenge.',
      txId,
      nonce,
    );
    res.status(401).json({ detail: 'Invalid challenge token.' });
    return;
  }

  const rawBodyBytes = (req as RawBodyRequest).rawBody ?? Buffer.alloc(0);
  const reqPath = req.originalUrl.split('?')[0];
  if (
    !verifyHmacSha512RawConstantTime(
      Q2_SECRET,
      req.method,
      reqPath,
      rawBodyBytes,
      ts,
      ch,
      salt,
      nonce,
      sig,
    )
  ) {
    addSecurityAlert(
      'INVALID_SIGNATURE',
      'HIGH',
      'Raw-body HMAC-SHA512 signature mismatch (constant-time comparison failed).',
      txId,
      nonce,
    );
    res.status(401).json({ detail: 'Invalid raw-body HMAC-SHA512 signature.' });
    return;
  }

  const parsedBody = (req.body || {}) as Record<string, unknown>;
  const amount = Math.round(Number(parsedBody.amount) * 100) / 100;
  const currency = isAllowedCurrency(parsedBody.currency) ? parsedBody.currency : tx.currency;
  const recipient = String(parsedBody.recipient || '');
  const memo = String(parsedBody.memo ?? '');
  const statusVal = isAllowedStatus(parsedBody.status) ? parsedBody.status : 'AUTHORIZED';

  const replayOutcome = consumeReplayAtomically(tx, nonce, {
    amount,
    currency,
    recipient,
    memo,
    status: statusVal,
  });
  if (!replayOutcome.accepted) {
    addSecurityAlert(
      replayOutcome.eventType ?? 'REPLAY_REJECTED',
      'HIGH',
      replayOutcome.detail ?? 'Replay rejected.',
      txId,
      nonce,
    );
    const detail = replayOutcome.eventType === 'REPLAY_DUPLICATE_NONCE'
      ? 'Replay detected: nonce has already been used.'
      : 'Replay detected: transaction has already been updated.';
    res.status(replayOutcome.httpStatus ?? 409).json({ detail });
    return;
  }

  res.json({
      ...tx,
    replay_protection: 'verified',
  });
});

app.get('/api/q2/security/alerts', (_req: Request, res: Response) => {
  res.json({ alerts: securityAlerts });
});

app.get('/api/q2/transactions', (_req: Request, res: Response) => {
  res.json({ transactions: Array.from(transactions.values()).reverse() });
});

app.post('/api/q2/reset', (_req: Request, res: Response) => {
  transactions.clear();
  usedNonces.clear();
  securityAlerts.length = 0;
  res.json({ ok: true });
});

// Assignment file explorer & real test report routes
app.get('/api/files', (_req: Request, res: Response) => {
  res.json({ root: 'FrugalTesting_Assignment', files: listAssignmentFiles(ASSIGNMENT_ROOT) });
});

app.get('/api/files/content', (req: Request, res: Response) => {
  const relPath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!relPath || relPath.includes('\0')) {
    res.status(400).json({ error: 'Valid path query parameter is required.' });
    return;
  }
  const resolved = path.resolve(ASSIGNMENT_ROOT, relPath);
  if (!resolved.startsWith(ASSIGNMENT_ROOT + path.sep)) {
    res.status(403).json({ error: 'Access denied outside assignment directory.' });
    return;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const content = fs.readFileSync(resolved, 'utf8');
  res.json({ path: relPath.replace(/\\/g, '/'), content });
});

app.get('/api/test-report', (_req: Request, res: Response) => {
  const reportPath = path.join(ASSIGNMENT_ROOT, 'ACTUAL_TEST_REPORT.json');
  if (!fs.existsSync(reportPath)) {
    res.status(404).json({ error: 'Test report not yet generated.' });
    return;
  }
  res.json(JSON.parse(fs.readFileSync(reportPath, 'utf8')));
});

// ---------------------------------------------------------------------------
// Vite Dev Middleware / Production Static Serving + WebSocket Upgrade
// ---------------------------------------------------------------------------
async function bootstrap(): Promise<void> {
  const server = http.createServer(app);

  // Attach RFC 6455 WebSocket upgrade specifically for /ws/q1
  server.on('upgrade', (req, socket, head) => {
    const reqUrl = (req.url || '').split('?')[0];
    if (reqUrl !== '/ws/q1') {
      return;
    }
    const wsKey = req.headers['sec-websocket-key'];
    if (typeof wsKey !== 'string' || !wsKey) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID, 'ascii')
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n'),
    );

    wsClients.add(socket);
    socket.write(
      encodeWsTextFrame(
        JSON.stringify({
          type: 'snapshot',
          sequence: q1Sequence,
          rows: GRID_ROWS,
          cols: GRID_COLS,
          grid: q1Grid,
          max_jitter_ms: MAX_JITTER_MS,
          timestamp: Date.now(),
        }),
      ),
    );

    // Handle close frame / disconnect cleanly
    socket.on('close', () => wsClients.delete(socket));
    socket.on('error', () => wsClients.delete(socket));
    if (head && head.length > 0) {
      // Ignore unexpected initial client bytes
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  scheduleNextQ1Broadcast();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Frugal Testing Engineering Lab listening on http://localhost:${PORT}`);
  });
}

void bootstrap();

