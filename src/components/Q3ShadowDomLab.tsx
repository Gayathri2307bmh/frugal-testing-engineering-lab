import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Search, XCircle } from 'lucide-react';
import { markMilestone } from '../lib/progress';

interface ProbeResult {
  label: string;
  works: boolean;
  reason: string;
  code: string;
}

function registerSimpleDemoComponents() {
  const randomClass = (prefix: string) =>
    `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

  if (!customElements.get('demo-action-controls')) {
    class DemoActionControls extends HTMLElement {
      private approved = false;
      private timer: number | null = null;

      constructor() {
        super();
        this.attachShadow({ mode: 'open' });
      }

      connectedCallback() {
        if (!this.shadowRoot) return;
        this.shadowRoot.innerHTML = `
          <style>
            :host { display: block; margin-top: 12px; }
            .row { display: flex; flex-wrap: wrap; gap: 8px; }
            button {
              font: inherit; font-size: 13px; font-weight: 600; padding: 8px 14px;
              border-radius: 8px; border: 1px solid #0f172a; background: #0f172a; color: #fff; cursor: pointer;
            }
            button[data-alt] { background: #fff; color: #0f172a; border-color: #cbd5e1; }
            button[aria-pressed="true"] { background: #166534; border-color: #166534; }
            .status { margin-top: 10px; font-size: 12px; color: #334155; }
          </style>
          <div role="group" aria-label="Deployment actions" class="row">
            <button type="button" id="approve-btn" aria-pressed="false">Approve Release</button>
            <button type="button" id="verify-btn" data-alt="1">Verify Checksum</button>
            <button type="button" id="reset-btn" data-alt="1">Reset</button>
          </div>
          <div role="status" aria-live="polite" id="status" class="status">Status: Waiting for approval</div>
        `;
        const approveBtn = this.shadowRoot.getElementById('approve-btn') as HTMLButtonElement;
        const verifyBtn = this.shadowRoot.getElementById('verify-btn') as HTMLButtonElement;
        const resetBtn = this.shadowRoot.getElementById('reset-btn') as HTMLButtonElement;
        const statusEl = this.shadowRoot.getElementById('status') as HTMLElement;

        const rotate = () => {
          approveBtn.className = randomClass('dyn_btn');
          verifyBtn.className = randomClass('dyn_sec');
          resetBtn.className = randomClass('dyn_rst');
        };
        rotate();
        this.timer = window.setInterval(rotate, 1200);

        approveBtn.addEventListener('click', () => {
          this.approved = !this.approved;
          approveBtn.setAttribute('aria-pressed', String(this.approved));
          statusEl.textContent = this.approved ? 'Status: Approved' : 'Status: Waiting for approval';
        });
        verifyBtn.addEventListener('click', () => {
          statusEl.textContent = 'Status: Checksum looks good';
        });
        resetBtn.addEventListener('click', () => {
          this.approved = false;
          approveBtn.setAttribute('aria-pressed', 'false');
          statusEl.textContent = 'Status: Waiting for approval';
        });
      }

      disconnectedCallback() {
        if (this.timer !== null) window.clearInterval(this.timer);
      }
    }
    customElements.define('demo-action-controls', DemoActionControls);
  }

  if (!customElements.get('demo-sealed-vault')) {
    class DemoSealedVault extends HTMLElement {
      constructor() {
        super();
        const closed = this.attachShadow({ mode: 'closed' });
        closed.innerHTML = `
          <style>
            :host { display: block; margin-top: 14px; }
            .box { border: 1px solid #cbd5e1; background: #f8fafc; border-radius: 8px; padding: 14px; }
            .t { font-size: 13px; font-weight: 600; color: #0f172a; }
            p { font-size: 12px; color: #475569; margin: 4px 0 10px; line-height: 1.45; }
            button {
              font: inherit; font-size: 12px; font-weight: 600; padding: 6px 12px;
              border-radius: 6px; border: 1px solid #475569; background: #fff; color: #0f172a; cursor: pointer;
            }
          </style>
          <section class="box" role="region" aria-label="Locked folder demo">
            <div class="t">Closed Box (Locked Shadow DOM)</div>
            <p>Normal webpage JavaScript cannot peek inside this box.</p>
            <button type="button" id="v-btn" aria-label="Test locked button">Try Clicking Inside</button>
            <div id="v-out" role="status" aria-live="polite" style="font-size:12px;margin-top:8px;color:#334155;"></div>
          </section>
        `;
        const btn = closed.getElementById('v-btn') as HTMLButtonElement;
        const out = closed.getElementById('v-out') as HTMLElement;
        btn.addEventListener('click', () => {
          out.textContent = 'It works for real users, even though page scripts cannot see inside.';
        });
      }
    }
    customElements.define('demo-sealed-vault', DemoSealedVault);
  }

  if (!customElements.get('demo-security-panel')) {
    class DemoSecurityPanel extends HTMLElement {
      private expanded = true;

      constructor() {
        super();
        this.attachShadow({ mode: 'open' });
      }

      connectedCallback() {
        if (!this.shadowRoot) return;
        this.shadowRoot.innerHTML = `
          <style>
            :host { display: block; }
            .card { border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px; background: #fff; }
            .head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
            h3 { margin: 0; font-size: 14px; font-weight: 600; color: #0f172a; }
            button.t {
              font: inherit; font-size: 12px; font-weight: 600; padding: 5px 10px;
              border-radius: 6px; border: 1px solid #cbd5e1; background: #f8fafc; color: #0f172a; cursor: pointer;
            }
          </style>
          <section class="card" role="region" aria-label="Security approval panel">
            <div class="head">
              <h3>Open Box (Buttons live inside)</h3>
              <button type="button" id="tog" class="t" aria-expanded="true">Hide</button>
            </div>
            <div id="body">
              <demo-action-controls></demo-action-controls>
              <demo-sealed-vault></demo-sealed-vault>
            </div>
          </section>
        `;
        const tog = this.shadowRoot.getElementById('tog') as HTMLButtonElement;
        const body = this.shadowRoot.getElementById('body') as HTMLElement;
        tog.addEventListener('click', () => {
          this.expanded = !this.expanded;
          tog.setAttribute('aria-expanded', String(this.expanded));
          tog.textContent = this.expanded ? 'Hide' : 'Show';
          body.hidden = !this.expanded;
        });
      }
    }
    customElements.define('demo-security-panel', DemoSecurityPanel);
  }

  if (!customElements.get('demo-app-shell')) {
    class DemoAppShell extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: 'open' });
      }
      connectedCallback() {
        if (!this.shadowRoot) return;
        this.shadowRoot.innerHTML = `
          <style>
            :host { display: block; }
            .shell { border: 1px solid #cbd5e1; border-radius: 12px; padding: 14px; background: #f8fafc; }
          </style>
          <div class="shell" role="application" aria-label="Nested Shadow DOM demo">
            <demo-security-panel></demo-security-panel>
          </div>
        `;
      }
    }
    customElements.define('demo-app-shell', DemoAppShell);
  }
}

export function Q3ShadowDomLab() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [results, setResults] = useState<ProbeResult[]>([]);
  const [currentClass, setCurrentClass] = useState('...');
  const [showPrompt, setShowPrompt] = useState(false);
  const [promptText, setPromptText] = useState('');

  useEffect(() => {
    registerSimpleDemoComponents();
    const mount = hostRef.current;
    if (mount && !mount.querySelector('demo-app-shell')) {
      mount.appendChild(document.createElement('demo-app-shell'));
    }

    const timer = window.setInterval(() => {
      const shell = mount?.querySelector('demo-app-shell');
      const panel = shell?.shadowRoot?.querySelector('demo-security-panel');
      const controls = panel?.shadowRoot?.querySelector('demo-action-controls');
      const btn = controls?.shadowRoot?.getElementById('approve-btn');
      if (btn) setCurrentClass(btn.className);
    }, 600);

    fetch('/api/files/content?path=Q3_Shadow_DOM/prompts/accessibility_prompt.md')
      .then((res) => res.json())
      .then((data) => {
        if (typeof data.content === 'string') setPromptText(data.content);
      })
      .catch(() => {});

    return () => window.clearInterval(timer);
  }, []);

  const runCheck = () => {
    const mount = hostRef.current;
    const shell = mount?.querySelector('demo-app-shell');
    const panel = shell?.shadowRoot?.querySelector('demo-security-panel');
    const controls = panel?.shadowRoot?.querySelector('demo-action-controls');
    const vault = panel?.shadowRoot?.querySelector('demo-sealed-vault');

    const directCss = document.querySelector('#approve-btn');
    const oldClass = controls?.shadowRoot?.querySelector('.dyn_old_name');
    const roleBtn = controls?.shadowRoot?.querySelector('button[aria-pressed]');
    const lockedRoot = vault?.shadowRoot ?? null;

    markMilestone('q3_probe');

    setResults([
      {
        label: 'Human button label (Best)',
        works: Boolean(roleBtn),
        reason: 'Always works inside open Shadow DOM even when CSS classes change.',
        code: 'page.get_by_role("button", name="Approve Release")',
      },
      {
        label: 'CSS class selector',
        works: Boolean(oldClass),
        reason: `Breaks because the class rotates every second (now .${currentClass}).`,
        code: 'page.locator(".dyn_old_name")',
      },
      {
        label: 'Normal document.querySelector',
        works: Boolean(directCss),
        reason: 'Stops at the Shadow DOM boundary and returns null.',
        code: 'document.querySelector("#approve-btn")',
      },
      {
        label: 'Closed Shadow DOM root',
        works: Boolean(lockedRoot),
        reason: 'Intentionally returns null so normal page scripts cannot inspect inside.',
        code: 'vault.shadowRoot  # -> null',
      },
    ]);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <p className="text-xs font-semibold text-teal-700">
            Part 3 · Rotating class: <span className="font-mono">.{currentClass}</span>
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            Hidden Buttons (Shadow DOM)
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            See why Playwright&apos;s role-based locators stay reliable across nested Shadow DOM
            and changing class names — plus the exact code to show your interviewer.
          </p>
        </div>
        <button
          type="button"
          onClick={runCheck}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <Search className="w-4 h-4" />
          Test Ways to Find Buttons
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <p className="text-xs font-semibold text-slate-500 mb-3">How the boxes are nested</p>
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <span className="px-3 py-1.5 rounded-md bg-slate-100 text-slate-800">app-shell (open)</span>
          <span className="text-slate-400">→</span>
          <span className="px-3 py-1.5 rounded-md bg-slate-100 text-slate-800">security-panel (open)</span>
          <span className="text-slate-400">→</span>
          <span className="px-3 py-1.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200">
            action-controls (open)
          </span>
          <span className="text-slate-400">+</span>
          <span className="px-3 py-1.5 rounded-md bg-red-50 text-red-800 border border-red-200">
            sealed-vault (closed)
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <div ref={hostRef} />

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h2 className="text-sm font-semibold text-slate-900">Which Search Method Works?</h2>
          </div>
          <div className="divide-y divide-slate-100">
            {results.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">
                Click &ldquo;Test Ways to Find Buttons&rdquo; to compare Playwright locators against
                plain CSS selectors.
              </p>
            ) : (
              results.map((r) => (
                <div key={r.label} className="p-5 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <span className="text-sm font-semibold text-slate-900">{r.label}</span>
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-semibold shrink-0 ${
                        r.works ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {r.works ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <XCircle className="w-4 h-4" />
                      )}
                      {r.works ? 'Works' : 'Blocked'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">{r.reason}</p>
                  <code className="block px-2.5 py-1.5 rounded bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto">
                    {r.code}
                  </code>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowPrompt((v) => !v)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Read the AI Testing Instructions (accessibility_prompt.md)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Expand to read or copy the system prompt included in your submission.
            </p>
          </div>
          {showPrompt ? (
            <ChevronUp className="w-4 h-4 text-slate-500" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500" />
          )}
        </button>
        {showPrompt && (
          <pre className="p-5 border-t border-slate-100 text-xs font-mono text-slate-800 bg-slate-50 overflow-x-auto max-h-96 leading-relaxed whitespace-pre-wrap">
            {promptText || 'Loading prompt...'}
          </pre>
        )}
      </section>
    </div>
  );
}
