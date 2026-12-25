import { useEffect, useState } from 'react';
import { Check, Copy, FileText, Search } from 'lucide-react';

interface FileEntry {
  path: string;
  size: number;
}

export function FilesPanel() {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [query, setQuery] = useState('');
  const [selectedPath, setSelectedPath] = useState('MASTER_README.md');
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/api/files')
      .then((res) => res.json())
      .then((data) => {
        const list = (data.files || []) as FileEntry[];
        setFiles(list);
        if (list.length > 0 && !list.some((f) => f.path === selectedPath)) {
          setSelectedPath(list[0].path);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedPath) return;
    setLoading(true);
    fetch(`/api/files/content?path=${encodeURIComponent(selectedPath)}`)
      .then((res) => res.json())
      .then((data) => {
        setContent(typeof data.content === 'string' ? data.content : '');
        setLoading(false);
      })
      .catch(() => {
        setContent('Unable to read this file.');
        setLoading(false);
      });
  }, [selectedPath]);

  const filtered = files.filter((f) =>
    f.path.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-teal-700">{files.length} project files</p>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">Your Project Files</h1>
        <p className="text-sm text-slate-600">
          Search by name or folder, then click any file to read or copy its code.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-3 border-b border-slate-100">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search files (e.g. hmac, canvas)"
                className="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
          </div>
          <div className="divide-y divide-slate-100 max-h-[500px] overflow-y-auto">
            {filtered.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">No files match &ldquo;{query}&rdquo;.</p>
            ) : (
              filtered.map((file) => {
                const active = file.path === selectedPath;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedPath(file.path)}
                    className={`w-full text-left px-4 py-3 flex items-center gap-2.5 text-xs transition-colors cursor-pointer ${
                      active ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5 shrink-0 opacity-75" />
                    <span className="truncate font-medium">{file.path}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
            <span className="text-xs font-semibold text-slate-800 truncate">{selectedPath}</span>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-emerald-700" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copied ? 'Copied!' : 'Copy Code'}
            </button>
          </div>
          {loading ? (
            <div className="h-80 animate-pulse bg-slate-50" />
          ) : (
            <pre className="p-5 text-xs font-mono text-slate-800 overflow-x-auto max-h-[520px] leading-relaxed">
              {content}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
