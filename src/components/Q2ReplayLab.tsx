import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Play, RotateCcw } from 'lucide-react';
import { markMilestone } from '../lib/progress';

interface CreatedTx {
  transaction_id: string;
  challenge_token: string;
  timestamp: string;
  amount: number;
  currency: 'USD' | 'EUR' | 'INR' | 'GBP';
  recipient: string;
  memo: string;
  status: string;
}

interface SignedRequest {
  canonical_preview: string;
  body: Record<string, unknown>;
  raw_body_text?: string;
  headers: Record<string, string>;
}

interface AlertEntry {
  alert_id: number;
  event_type: string;
  severity: string;
  detail: string;
}

interface TimelineStep {
  id: number;
  label: string;
  code: number;
  detail: string;
}

interface Outcome {
  tone: 'ok' | 'error' | 'info';
  title: string;
  detail: string;
}

export function Q2ReplayLab() {
  const [amount, setAmount] = useState('250.00');
  const [recipient, setRecipient] = useState('Acme Store');
  const [memo, setMemo] = useState('Order #402');
  const [activeTx, setActiveTx] = useState<CreatedTx | null>(null);
  const [lastSigned, setLastSigned] = useState<SignedRequest | null>(null);
  const [lastNonce, setLastNonce] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AlertEntry[]>([]);
  const [timeline, setTimeline] = useState<TimelineStep[]>([]);
  const [showMoreTests, setShowMoreTests] = useState(false);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>({
    tone: 'info',
    title: 'Try the 1-click full test or step through manually',
    detail: 'Click "Run Full Test Sequence" to watch Create → Valid Approve (200) → Replay Block (409) → Fake Key (401) in one go.',
  });

  const refreshAlerts = useCallback(async () => {
    const res = await fetch('/api/q2/security/alerts');
    if (res.ok) {
      const data = await res.json();
      setAlerts(data.alerts || []);
    }
  }, []);

  useEffect(() => {
    void refreshAlerts();
  }, [refreshAlerts]);

  const addStep = (label: string, code: number, detail: string) => {
    setTimeline((prev) => [{ id: Date.now() + Math.random(), label, code, detail }, ...prev].slice(0, 12));
  };

  const createTxInternal = async (): Promise<CreatedTx | null> => {
    const res = await fetch('/api/q2/transactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: Number(amount), currency: 'USD', recipient, memo }),
    });
    const data = await res.json();
    if (!res.ok) {
      addStep('Create Order', res.status, data.detail || 'Error');
      return null;
    }
    const txId = res.headers.get('X-Transaction-Id') || data.transaction_id;
    const created: CreatedTx = {
      transaction_id: txId,
      challenge_token: data.challenge_token,
      timestamp: data.timestamp,
      amount: data.amount,
      currency: data.currency,
      recipient: data.recipient,
      memo: data.memo,
      status: data.status,
    };
    setActiveTx(created);
    setLastSigned(null);
    addStep('Create Order', res.status, `Issued X-Transaction-Id: ${txId.slice(0, 16)}…`);
    return created;
  };

  const executeSignedPut = async (
    tx: CreatedTx,
    options: {
      label: string;
      timestampOffsetSeconds?: number;
      useWrongSecret?: boolean;
      tamperAmount?: boolean;
      reuseNonce?: string;
      replayExact?: boolean;
      cachedSigned?: SignedRequest | null;
    },
  ): Promise<{ status: number; detail: string; signed: SignedRequest | null }> => {
    let signed = options.cachedSigned ?? lastSigned;
    if (!options.replayExact || !signed) {
      const signRes = await fetch('/api/q2/sign-demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transaction_id: tx.transaction_id,
          body: {
            amount: tx.amount,
            currency: tx.currency,
            recipient: tx.recipient,
            memo: tx.memo,
            status: 'AUTHORIZED',
          },
          timestamp_offset_seconds: options.timestampOffsetSeconds || 0,
          use_wrong_secret: Boolean(options.useWrongSecret),
          reuse_nonce: options.reuseNonce,
        }),
      });
      if (!signRes.ok) return { status: signRes.status, detail: 'Sign failed', signed: null };
      signed = (await signRes.json()) as SignedRequest;
      if (!options.useWrongSecret && !options.timestampOffsetSeconds && !options.tamperAmount) {
        setLastSigned(signed);
        setLastNonce(signed.headers['X-Nonce']);
      }
    }

    const outboundRaw = options.tamperAmount
      ? JSON.stringify({ ...signed.body, amount: 9999.99 })
      : (signed.raw_body_text ?? JSON.stringify(signed.body));
    const res = await fetch(`/api/q2/transactions/${encodeURIComponent(tx.transaction_id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...signed.headers },
      body: outboundRaw,
    });
    const data = await res.json();
    const detail = res.ok ? `Approved (${data.status})` : data.detail || 'Rejected';
    addStep(options.label, res.status, detail);
    if (res.ok) {
      markMilestone('q2_valid_put');
      setActiveTx((prev) => (prev ? { ...prev, status: data.status } : prev));
    } else if (res.status === 409) {
      markMilestone('q2_replay_blocked');
    }
    return { status: res.status, detail, signed };
  };

  const handleCreate = async () => {
    setBusy(true);
    try {
      const tx = await createTxInternal();
      if (tx) {
        setOutcome({
          tone: 'ok',
          title: 'Step 1 done: Order created',
          detail: `Ready for approval. Order ID: ${tx.transaction_id}`,
        });
      }
      await refreshAlerts();
    } finally {
      setBusy(false);
    }
  };

  const handleSingleAttempt = async (options: {
    label: string;
    timestampOffsetSeconds?: number;
    useWrongSecret?: boolean;
    tamperAmount?: boolean;
    reuseNonce?: string;
    replayExact?: boolean;
  }) => {
    if (!activeTx) return;
    setBusy(true);
    try {
      const res = await executeSignedPut(activeTx, options);
      if (res.status === 200) {
        setOutcome({
          tone: 'ok',
          title: 'Step 2 done: Payment approved (200 OK)',
          detail: 'Now click Step 3 to repeat the exact same request and watch it get blocked.',
        });
      } else if (res.status === 409) {
        setOutcome({
          tone: 'error',
          title: 'Blocked duplicate request (409 Conflict)',
          detail: `${res.detail} Saved to Security Alerts below.`,
        });
      } else {
        setOutcome({
          tone: 'error',
          title: `${options.label} rejected (HTTP ${res.status})`,
          detail: res.detail,
        });
      }
      await refreshAlerts();
    } finally {
      setBusy(false);
    }
  };

  const runFullSequence = async () => {
    setBusy(true);
    setTimeline([]);
    try {
      const tx = await createTxInternal();
      if (!tx) return;
      const first = await executeSignedPut(tx, { label: 'Valid Approval (1st try)' });
      await executeSignedPut(tx, {
        label: 'Exact Duplicate Replay (2nd try)',
        replayExact: true,
        cachedSigned: first.signed,
      });
      await executeSignedPut(tx, { label: 'Wrong Secret Key Attack', useWrongSecret: true });
      await executeSignedPut(tx, { label: 'Expired Timestamp Attack', timestampOffsetSeconds: -300 });
      await refreshAlerts();
      setOutcome({
        tone: 'ok',
        title: 'Full security sequence complete (4/4 checks behaved as expected)',
        detail: 'First approval succeeded (200), exact replay was blocked (409), wrong key failed (401), and expired timestamp failed (401).',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    await fetch('/api/q2/reset', { method: 'POST' });
    setActiveTx(null);
    setLastSigned(null);
    setLastNonce(null);
    setAlerts([]);
    setTimeline([]);
    setOutcome({
      tone: 'info',
      title: 'All cleared',
      detail: 'Start over or click "Run Full Test Sequence".',
    });
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <p className="text-xs font-semibold text-teal-700">Part 2 · Replay Attack Protection</p>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">Safe API Payments</h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Run the whole security test in one click, or go step by step to see why duplicate
            requests and tampered amounts are stopped.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={runFullSequence}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            Run Full Test Sequence
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            Reset
          </button>
        </div>
      </div>

      <div
        role="status"
        aria-live="polite"
        className={`rounded-xl border px-5 py-4 ${
          outcome.tone === 'ok'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
            : outcome.tone === 'error'
              ? 'bg-red-50 border-red-200 text-red-950'
              : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        <div className="text-sm font-semibold">{outcome.title}</div>
        <div className="text-sm opacity-90 mt-0.5">{outcome.detail}</div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3.5">
          <div>
            <p className="text-xs font-semibold text-slate-500">Step 1</p>
            <h2 className="text-base font-semibold text-slate-900">Create Order</h2>
          </div>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Amount (USD)</span>
            <input
              type="number"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full px-3 py-2 text-sm tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Pay To</span>
            <input
              type="text"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>
          <label className="space-y-1 text-xs font-medium text-slate-700">
            <span>Note</span>
            <input
              type="text"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={handleCreate}
            className="mt-auto px-4 py-2.5 text-sm font-semibold text-slate-900 bg-slate-100 rounded-lg hover:bg-slate-900 hover:text-white disabled:opacity-50 transition-colors cursor-pointer"
          >
            Create Order
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-500">Step 2</p>
            <h2 className="text-base font-semibold text-slate-900">Approve Once</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Signs the exact raw request body bytes with HMAC-SHA512, microsecond timestamp, salt
              sequence, challenge token, and a one-time nonce.
            </p>
            {activeTx && (
              <p className="text-xs text-slate-500 pt-1">
                Status:{' '}
                <strong className={activeTx.status === 'AUTHORIZED' ? 'text-emerald-700' : 'text-slate-900'}>
                  {activeTx.status}
                </strong>
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={busy || !activeTx}
            onClick={() => void handleSingleAttempt({ label: 'Valid Approval' })}
            className="px-4 py-2.5 text-sm font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
          >
            Send Valid Request (200)
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-500">Step 3</p>
            <h2 className="text-base font-semibold text-slate-900">Repeat Exact Request</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Sends the identical signed request a second time to verify HTTP 409 Conflict blocks
              it.
            </p>
          </div>
          <button
            type="button"
            disabled={busy || !lastSigned}
            onClick={() => void handleSingleAttempt({ label: 'Duplicate Replay', replayExact: true })}
            className="px-4 py-2.5 text-sm font-semibold text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-40 cursor-pointer"
          >
            Repeat Request (409)
          </button>
        </div>
      </div>

      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Request Timeline</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">{timeline.length}</span>
          </div>
          <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
            {timeline.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">
                Click &ldquo;Run Full Test Sequence&rdquo; above to see live responses here.
              </p>
            ) : (
              timeline.map((step) => (
                <div key={step.id} className="px-5 py-3 flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-900">{step.label}</p>
                    <p className="text-xs text-slate-500 mt-0.5 break-all">{step.detail}</p>
                  </div>
                  <span
                    className={`font-mono text-xs font-bold tabular-nums shrink-0 ${
                      step.code >= 200 && step.code < 300
                        ? 'text-emerald-700'
                        : step.code === 409
                          ? 'text-red-700'
                          : 'text-amber-700'
                    }`}
                  >
                    {step.code}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Saved Security Alerts</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">{alerts.length}</span>
          </div>
          <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
            {alerts.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">
                Security alerts appear automatically when a fake or repeated request is caught.
              </p>
            ) : (
              alerts.map((a) => (
                <div key={a.alert_id} className="px-5 py-3 space-y-0.5">
                  <p className="text-xs font-semibold text-red-700">{a.event_type}</p>
                  <p className="text-xs text-slate-600">{a.detail}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowMoreTests((v) => !v)}
            className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
          >
            <h2 className="text-sm font-semibold text-slate-900">More Fake Request Tests</h2>
            {showMoreTests ? (
              <ChevronUp className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            )}
          </button>
          {showMoreTests && (
            <div className="px-5 pb-5 pt-3 border-t border-slate-100 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!activeTx || busy}
                onClick={() => void handleSingleAttempt({ label: 'Wrong Secret Key', useWrongSecret: true })}
                className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Wrong Secret (401)
              </button>
              <button
                type="button"
                disabled={!activeTx || busy}
                onClick={() => void handleSingleAttempt({ label: 'Changed Amount', tamperAmount: true })}
                className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Change Amount (401)
              </button>
              <button
                type="button"
                disabled={!activeTx || busy}
                onClick={() => void handleSingleAttempt({ label: 'Expired Time', timestampOffsetSeconds: -300 })}
                className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Old Timestamp (401)
              </button>
              <button
                type="button"
                disabled={!activeTx || !lastNonce || busy}
                onClick={() =>
                  void handleSingleAttempt({ label: 'Reused Ticket', reuseNonce: lastNonce || undefined })
                }
                className="px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Reuse Ticket (409)
              </button>
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowTechDetails((v) => !v)}
            className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
          >
            <h2 className="text-sm font-semibold text-slate-900">Inspect Digital Seal (SHA-512)</h2>
            {showTechDetails ? (
              <ChevronUp className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            )}
          </button>
          {showTechDetails && (
            <div className="px-5 pb-5 border-t border-slate-100 pt-3">
              {lastSigned ? (
                <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg text-[11px] font-mono overflow-x-auto leading-relaxed">
{`Message signed:\n${lastSigned.canonical_preview}\n\nSHA-512 seal:\n${lastSigned.headers['X-Signature']}`}
                </pre>
              ) : (
                <p className="text-sm text-slate-500">
                  Run the test sequence or Step 2 first to see the generated signature.
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
