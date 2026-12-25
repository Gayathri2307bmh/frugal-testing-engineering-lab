import { useState } from 'react';
import { FilesPanel } from './components/FilesPanel';
import { OverviewPanel } from './components/OverviewPanel';
import { Q1CanvasLab } from './components/Q1CanvasLab';
import { Q2ReplayLab } from './components/Q2ReplayLab';
import { Q3ShadowDomLab } from './components/Q3ShadowDomLab';

export type TabId = 'overview' | 'q1' | 'q2' | 'q3' | 'files';

const NAV_LINKS: Array<{ id: TabId; label: string }> = [
  { id: 'overview', label: 'Home' },
  { id: 'q1', label: '1. Canvas' },
  { id: 'q2', label: '2. API Security' },
  { id: 'q3', label: '3. Shadow DOM' },
  { id: 'files', label: 'Files' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('overview');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Frugal Testing Lab
          </button>

          <nav aria-label="Main navigation" className="hidden md:flex items-center gap-6">
            {NAV_LINKS.map((link) => {
              const active = activeTab === link.id;
              return (
                <button
                  key={link.id}
                  type="button"
                  onClick={() => setActiveTab(link.id)}
                  className={`text-sm py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
                    active
                      ? 'font-semibold text-slate-900 border-slate-900'
                      : 'font-medium text-slate-600 border-transparent hover:text-slate-900'
                  }`}
                >
                  {link.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => setActiveTab('files')}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Open Files
          </button>
        </div>

        <nav
          aria-label="Mobile navigation"
          className="md:hidden border-t border-slate-100 px-4 py-2 flex items-center gap-2 overflow-x-auto"
        >
          {NAV_LINKS.map((link) => {
            const active = activeTab === link.id;
            return (
              <button
                key={link.id}
                type="button"
                onClick={() => setActiveTab(link.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {link.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-5 sm:px-8 py-10">
        {activeTab === 'overview' && <OverviewPanel onNavigate={setActiveTab} />}
        {activeTab === 'q1' && <Q1CanvasLab />}
        {activeTab === 'q2' && <Q2ReplayLab />}
        {activeTab === 'q3' && <Q3ShadowDomLab />}
        {activeTab === 'files' && <FilesPanel />}
      </main>

      <footer className="border-t border-slate-200 bg-white mt-12">
        <div className="max-w-5xl mx-auto px-5 sm:px-8 py-5 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>Frugal Testing Assignment Practice Workspace</span>
          <span>Section A · Q1, Q2, and Q3</span>
        </div>
      </footer>
    </div>
  );
}
