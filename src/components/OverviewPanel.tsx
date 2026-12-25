import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Copy,
  RotateCcw,
} from 'lucide-react';
import type { TabId } from '../App';
import {
  loadProgress,
  resetProgress,
  toggleChecklistItem,
  type LabProgress,
  type MilestoneKey,
} from '../lib/progress';

interface NormalizedTestEntry {
  suite: string;
  name: string;
  status: 'PASS' | 'FAIL' | 'LOCAL';
  detail: string;
}

interface NormalizedTestReport {
  tests: NormalizedTestEntry[];
  testsPassed: number;
  testsFailed: number;
  localOnly: number;
  syntaxPassed: number;
  syntaxTotal: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTestReport(raw: unknown): NormalizedTestReport | null {
  if (!isRecord(raw)) return null;

  // Support legacy { tests, summary } format safely if ever returned.
  if (Array.isArray(raw.tests) && isRecord(raw.summary)) {
    const tests: NormalizedTestEntry[] = raw.tests.map((item) => {
      const t = isRecord(item) ? item : {};
      const st = String(t.status || '').toUpperCase();
      return {
        suite: String(t.suite || 'Check'),
        name: String(t.name || 'Unnamed check'),
        status: st === 'PASS' ? 'PASS' : st === 'FAIL' ? 'FAIL' : 'LOCAL',
        detail: String(t.detail || ''),
      };
    });
    return {
      tests,
      testsPassed: Number(raw.summary.tests_passed ?? 0),
      testsFailed: Number(raw.summary.tests_failed ?? 0),
      localOnly: tests.filter((t) => t.status === 'LOCAL').length,
      syntaxPassed: Number(raw.summary.syntax_checks_passed ?? 0),
      syntaxTotal: Number(raw.summary.syntax_checks_total ?? 0),
    };
  }

  const tests: NormalizedTestEntry[] = [];
  const pyCompile = isRecord(raw.py_compile) ? raw.py_compile : {};
  const pyValues = Object.values(pyCompile);
  const syntaxTotal = pyValues.length;
  const syntaxPassed = pyValues.filter((v) => v === 'PASS').length;

  const sleepAudit = isRecord(raw.static_sleep_audit) ? raw.static_sleep_audit : {};
  for (const [file, info] of Object.entries(sleepAudit)) {
    const rec = isRecord(info) ? info : {};
    const status = rec.status === 'PASS' ? 'PASS' : 'FAIL';
    const hits = Array.isArray(rec.prohibited_sleep_calls) ? rec.prohibited_sleep_calls.length : 0;
    tests.push({
      suite: 'Audit',
      name: `Zero fixed sleeps · ${file.split('/').pop() || file}`,
      status,
      detail: hits === 0 ? 'No wait_for_timeout() or sleep() calls found' : `${hits} prohibited sleep call(s)`,
    });
  }

  const pushModuleChecks = (suite: string, section: unknown) => {
    if (!isRecord(section)) return;
    for (const [key, val] of Object.entries(section)) {
      const label = key.replace(/_/g, ' ');
      if (typeof val === 'string') {
        const status: NormalizedTestEntry['status'] =
          val === 'PASS' ? 'PASS' : val === 'LOCAL_EXECUTION_REQUIRED' ? 'LOCAL' : 'FAIL';
        tests.push({ suite, name: label, status, detail: val });
      } else if (isRecord(val)) {
        const st = String(val.status || '');
        const status: NormalizedTestEntry['status'] =
          st === 'PASS' ? 'PASS' : st === 'LOCAL_EXECUTION_REQUIRED' ? 'LOCAL' : 'FAIL';
        let detail = '';
        if (typeof val.reason === 'string') {
          detail = val.reason;
        } else if (typeof val.identical_replay_elapsed_ms === 'number') {
          detail = `Replay blocked in ${val.identical_replay_elapsed_ms} ms · ${val.concurrent_200_count}×200 / ${val.concurrent_409_count}×409`;
        } else if (typeof val.rejected_count === 'string') {
          detail = `Rejected ${val.rejected_count} invalid numerical inputs`;
        } else if (typeof val.handshake === 'string') {
          detail = `${val.handshake} · Snapshot-first & corrupted frames rejected`;
        } else if (typeof val.randomized_max_ms === 'number') {
          detail = `${val.randomized_sample_count} samples within [${val.randomized_min_ms}, ${val.randomized_max_ms}] ms`;
        } else if (val.exact_raw_match === true) {
          detail = 'Whitespace, key reorder, method/path/nonce swap & wrong key rejected';
        } else if (val.valid_iso_microsecond_accepted === true) {
          detail = 'ISO-8601 microsecond + TZ enforced; epoch & ±120s skew rejected';
        } else if (val.blocked_when_open === true) {
          detail = `Blocked while OPEN, recovered to ${String(val.recovered_state || 'CLOSED')}`;
        } else if (val.snapshot_unchanged === true) {
          detail = `Injects row=${String(val.corrupted_row)} into state_update; snapshot unchanged`;
        } else if (Array.isArray(val.cell_1_2_center)) {
          detail = `Cell (1,2) dynamic center (${val.cell_1_2_center.join(', ')})`;
        } else {
          detail = st || 'Verified';
        }
        tests.push({ suite, name: label, status, detail });
      }
    }
  };

  pushModuleChecks('Q1', raw.q1_canvas_automation);
  pushModuleChecks('Q2', raw.q2_api_replay_testing);
  pushModuleChecks('Q3', raw.q3_shadow_dom);

  return {
    tests,
    testsPassed: tests.filter((t) => t.status === 'PASS').length,
    testsFailed: tests.filter((t) => t.status === 'FAIL').length,
    localOnly: tests.filter((t) => t.status === 'LOCAL').length,
    syntaxPassed,
    syntaxTotal,
  };
}

interface OverviewPanelProps {
  onNavigate: (tab: TabId) => void;
}

const MILESTONES: Array<{ key: MilestoneKey; tab: TabId; label: string }> = [
  { key: 'q1_demo', tab: 'q1', label: 'Run the Canvas guided demo' },
  { key: 'q1_bad_input', tab: 'q1', label: 'Block a bad Canvas input (1.7 or 1e5)' },
  { key: 'q2_valid_put', tab: 'q2', label: 'Approve a signed payment once (200)' },
  { key: 'q2_replay_blocked', tab: 'q2', label: 'Block a duplicate replay (409)' },
  { key: 'q3_probe', tab: 'q3', label: 'Run the Shadow DOM button check' },
];

const SIMPLE_PARTS: Array<{
  id: TabId;
  step: string;
  title: string;
  desc: string;
  learn: string;
  cta: string;
}> = [
  {
    id: 'q1',
    step: 'Part 1',
    title: 'Moving Canvas Grid',
    desc: 'Watch a gray box turn green, see the exact +15px drag path drawn live, and block corrupted numbers safely.',
    learn: 'Pixel watching · Dynamic math · Safety switch',
    cta: 'Open Part 1',
  },
  {
    id: 'q2',
    step: 'Part 2',
    title: 'Safe API Payments',
    desc: 'Create an order, approve it once, and run a 1-click attack test to prove duplicate and fake requests are rejected.',
    learn: 'Digital seal · Replay guard · Security alerts',
    cta: 'Open Part 2',
  },
  {
    id: 'q3',
    step: 'Part 3',
    title: 'Hidden Buttons (Shadow DOM)',
    desc: 'Explore nested open and closed boxes, see why CSS selectors fail, and copy the exact safe Playwright code.',
    learn: 'Open vs closed · Role labels · AI prompt',
    cta: 'Open Part 3',
  },
];

const CHECKLIST_ITEMS = [
  {
    id: 'rec_q1',
    text: 'Record a 20-second clip of Part 1 (gray turns green, +15px drag arrow, and 1.7 rejected).',
  },
  {
    id: 'shot_q2',
    text: 'Capture Part 2 showing 200 OK on first request, 409 Conflict on replay, and saved alert.',
  },
  {
    id: 'shot_q3',
    text: 'Capture Part 3 showing closed Shadow DOM returns null while accessible label works.',
  },
  {
    id: 'run_pytest',
    text: 'Run pytest locally in all 3 folders and save screenshots of the green output.',
  },
];

const INTERVIEW_QA = [
  {
    q: 'If asked: Why didn’t you just use sleep(2) on the Canvas?',
    a: 'Fixed sleeps are slow when the app is fast and flaky when the network stalls. Instead, we check the box pixel color on every screen frame using requestAnimationFrame until gray changes to green.',
  },
  {
    q: 'If asked: What stops someone from changing the payment amount?',
    a: 'The server recomputes an HMAC-SHA512 seal over the exact raw request-body bytes, HTTP method, path, localized microsecond timestamp, challenge token, salt sequence, and nonce. Even a single space or one-cent change breaks the seal and returns HTTP 401 under constant-time comparison.',
  },
  {
    q: 'If asked: Can Playwright pierce a closed Shadow DOM with JavaScript?',
    a: 'No. By browser design, element.shadowRoot always returns null for closed Shadow DOM. Reliable tests stick to accessible roles, keyboard actions, and public custom events.',
  },
];

const LOCAL_COMMANDS = {
  windows: `# Part 2: Safe API Payments
cd FrugalTesting_Assignment\\Q2_API_Replay_Testing
python -m venv .venv
.venv\\Scripts\\Activate.ps1
pip install -r requirements.txt
$env:Q2_HMAC_SECRET = python -c "import secrets; print(secrets.token_hex(32))"
pytest -v

# Part 3: Shadow DOM
cd ..\\Q3_Shadow_DOM
pip install pytest playwright
playwright install chromium
pytest -v

# Part 1: Canvas & WebSocket
cd ..\\Q1_Canvas_Automation
pip install -r requirements.txt
playwright install chromium
python app\\websocket_server.py`,
  unix: `# Part 2: Safe API Payments
cd FrugalTesting_Assignment/Q2_API_Replay_Testing
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
export Q2_HMAC_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
pytest -v

# Part 3: Shadow DOM
cd ../Q3_Shadow_DOM
pip install pytest playwright && playwright install chromium
pytest -v

# Part 1: Canvas & WebSocket
cd ../Q1_Canvas_Automation
pip install -r requirements.txt && playwright install chromium
python3 app/websocket_server.py`,
};

export function OverviewPanel({ onNavigate }: OverviewPanelProps) {
  const [report, setReport] = useState<NormalizedTestReport | null>(null);
  const [showTestDetails, setShowTestDetails] = useState(false);
  const [osTab, setOsTab] = useState<'windows' | 'unix'>('windows');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [progress, setProgress] = useState<LabProgress>(() => loadProgress());

  useEffect(() => {
    fetch('/api/test-report')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const normalized = normalizeTestReport(data);
        if (normalized) setReport(normalized);
      })
      .catch(() => {});
  }, []);

  const doneMilestones = MILESTONES.filter((m) => progress.milestones[m.key]).length;
  const pct = Math.round((doneMilestones / MILESTONES.length) * 100);
  const doneChecks = CHECKLIST_ITEMS.filter((c) => progress.checklist[c.id]).length;

  const handleCopyCmd = async () => {
    try {
      await navigator.clipboard.writeText(LOCAL_COMMANDS[osTab]);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1600);
    } catch {
      setCopiedCmd(false);
    }
  };

  return (
    <div className="space-y-10">
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        <div className="lg:col-span-7 flex flex-col justify-center space-y-4">
          <p className="text-xs font-semibold text-teal-700">
            Guided Practice &amp; Demo Workspace
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance leading-tight">
            Understand, test, and present your assignment with confidence
          </h1>
          <p className="text-[15px] text-slate-600 leading-relaxed max-w-xl">
            Every interactive demo below mirrors the real Python files saved in{' '}
            <span className="font-mono text-[13px] text-slate-800">FrugalTesting_Assignment/</span>.
            Try each step once so you can walk your reviewer through it effortlessly.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => onNavigate('q1')}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Start with Part 1
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('files')}
              className="px-5 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
            >
              View Python Files
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">Your Readiness Progress</h2>
              <span className="text-xs font-semibold font-mono tabular-nums text-teal-700">
                {doneMilestones}/{MILESTONES.length} ({pct}%)
              </span>
            </div>
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-teal-600 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {MILESTONES.map((m) => {
              const done = progress.milestones[m.key];
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => onNavigate(m.tab)}
                  className="w-full py-2.5 flex items-center gap-3 text-left group cursor-pointer"
                >
                  {done ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <Circle className="w-4 h-4 text-slate-300 shrink-0 group-hover:text-slate-500" />
                  )}
                  <span
                    className={`text-xs flex-1 ${
                      done ? 'text-slate-500 line-through' : 'text-slate-800 font-medium group-hover:text-slate-950'
                    }`}
                  >
                    {m.label}
                  </span>
                </button>
              );
            })}
          </div>

          {doneMilestones > 0 && (
            <button
              type="button"
              onClick={() => setProgress(resetProgress())}
              className="self-start inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset progress
            </button>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {SIMPLE_PARTS.map((part) => (
          <div
            key={part.id}
            className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5 hover:border-slate-300 transition-colors"
          >
            <div className="space-y-2">
              <p className="text-xs font-semibold text-teal-700">{part.step}</p>
              <h2 className="text-lg font-semibold text-slate-900">{part.title}</h2>
              <p className="text-sm text-slate-600 leading-relaxed">{part.desc}</p>
              <p className="text-xs text-slate-500 pt-1">{part.learn}</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(part.id)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-900 bg-slate-100 rounded-lg hover:bg-slate-900 hover:text-white transition-colors w-full cursor-pointer"
            >
              {part.cta}
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ))}
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Run Tests on Your Laptop</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Copy these exact commands to run FastAPI, Playwright, and pytest locally.
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setOsTab('windows')}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  osTab === 'windows' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Windows
              </button>
              <button
                type="button"
                onClick={() => setOsTab('unix')}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  osTab === 'unix' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Mac / Linux
              </button>
            </div>
          </div>
          <div className="relative">
            <pre className="p-4 bg-slate-900 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto leading-relaxed">
              {LOCAL_COMMANDS[osTab]}
            </pre>
            <button
              type="button"
              onClick={handleCopyCmd}
              className="absolute top-3 right-3 inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-900 bg-white rounded-md hover:bg-slate-100 transition-colors cursor-pointer"
            >
              {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCmd ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">Submission Checklist</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {doneChecks}/{CHECKLIST_ITEMS.length}
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {CHECKLIST_ITEMS.map((item) => {
              const checked = Boolean(progress.checklist[item.id]);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setProgress(toggleChecklistItem(item.id))}
                  className="w-full py-3 flex items-start gap-3 text-left cursor-pointer"
                >
                  {checked ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <Circle className="w-4 h-4 text-slate-300 shrink-0 mt-0.5" />
                  )}
                  <span
                    className={`text-sm leading-snug ${
                      checked ? 'text-slate-400 line-through' : 'text-slate-700'
                    }`}
                  >
                    {item.text}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">Quick Interview Cheat Sheet</h2>
          </div>
          <div className="divide-y divide-slate-100">
            {INTERVIEW_QA.map((item) => (
              <div key={item.q} className="px-6 py-4 space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900">{item.q}</h3>
                <p className="text-sm text-slate-600 leading-relaxed">{item.a}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Verified Python Checks</h2>
              {report ? (
                <p className="text-xs text-emerald-700 font-semibold mt-0.5">
                  {report.testsPassed}/{report.testsPassed + report.testsFailed} passed ·{' '}
                  {report.syntaxPassed}/{report.syntaxTotal} compiled
                  {report.localOnly > 0 ? ` · ${report.localOnly} local pytest` : ''}
                </p>
              ) : (
                <p className="text-xs text-slate-500 mt-0.5">Loading report...</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowTestDetails((v) => !v)}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 cursor-pointer shrink-0"
            >
              {showTestDetails ? 'Hide' : 'Details'}
              {showTestDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
          {showTestDetails && report && (
            <div className="px-6 pb-4 border-t border-slate-100 divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {report.tests.map((t) => (
                <div key={`${t.suite}-${t.name}`} className="py-2.5 flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold text-slate-900">
                      <span className="text-slate-400 mr-1.5">{t.suite}</span>
                      {t.name}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">{t.detail}</p>
                  </div>
                  <span
                    className={`text-[11px] font-semibold shrink-0 ${
                      t.status === 'PASS'
                        ? 'text-emerald-700'
                        : t.status === 'LOCAL'
                          ? 'text-amber-700'
                          : 'text-red-700'
                    }`}
                  >
                    {t.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
