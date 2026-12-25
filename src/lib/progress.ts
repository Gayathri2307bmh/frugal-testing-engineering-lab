export type MilestoneKey =
  | 'q1_demo'
  | 'q1_bad_input'
  | 'q2_valid_put'
  | 'q2_replay_blocked'
  | 'q3_probe';

export interface LabProgress {
  milestones: Record<MilestoneKey, boolean>;
  checklist: Record<string, boolean>;
}

const STORAGE_KEY = 'frugal_testing_lab_progress_v1';

const DEFAULT_PROGRESS: LabProgress = {
  milestones: {
    q1_demo: false,
    q1_bad_input: false,
    q2_valid_put: false,
    q2_replay_blocked: false,
    q3_probe: false,
  },
  checklist: {},
};

export function loadProgress(): LabProgress {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PROGRESS;
    const parsed = JSON.parse(raw) as Partial<LabProgress>;
    return {
      milestones: { ...DEFAULT_PROGRESS.milestones, ...(parsed.milestones || {}) },
      checklist: { ...(parsed.checklist || {}) },
    };
  } catch {
    return DEFAULT_PROGRESS;
  }
}

export function saveProgress(next: LabProgress): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function markMilestone(key: MilestoneKey): LabProgress {
  const current = loadProgress();
  const next: LabProgress = {
    ...current,
    milestones: { ...current.milestones, [key]: true },
  };
  saveProgress(next);
  return next;
}

export function toggleChecklistItem(id: string): LabProgress {
  const current = loadProgress();
  const next: LabProgress = {
    ...current,
    checklist: { ...current.checklist, [id]: !current.checklist[id] },
  };
  saveProgress(next);
  return next;
}

export function resetProgress(): LabProgress {
  saveProgress(DEFAULT_PROGRESS);
  return DEFAULT_PROGRESS;
}
