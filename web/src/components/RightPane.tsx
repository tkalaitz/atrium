import { useEffect, useState } from 'react';
import {
  BookUp,
  Check,
  Edit3,
  FileText,
  PanelRightClose,
} from 'lucide-react';
import { formatRelativeTime } from '../lib/identity';
import type { Room } from '../types';
import { MarkdownView } from './MarkdownView';

interface RightPaneProps {
  room: Room | null;
  planMarkdown: string;
  planUpdatedAt: string;
  isDark: boolean;
  onSavePlan: (markdown: string) => Promise<void>;
  onPromotePlan: (markdown: string) => void;
  onCollapse: () => void;
}

export function RightPane({
  room,
  planMarkdown,
  planUpdatedAt,
  isDark,
  onSavePlan,
  onPromotePlan,
  onCollapse,
}: RightPaneProps) {
  // Plan editor state
  const [editingPlan, setEditingPlan] = useState(false);
  const [planDraft, setPlanDraft] = useState(planMarkdown);
  const [savingPlan, setSavingPlan] = useState(false);
  const [remotePlanChanged, setRemotePlanChanged] = useState(false);

  // Keep draft synced with incoming room/WebSocket updates unless user is mid-edit
  useEffect(() => {
    setEditingPlan(false);
    setPlanDraft(planMarkdown);
    setRemotePlanChanged(false);
  }, [room?.slug]);

  useEffect(() => {
    if (!editingPlan) {
      setPlanDraft(planMarkdown);
      setRemotePlanChanged(false);
    } else if (planMarkdown !== planDraft) {
      setRemotePlanChanged(true);
    }
  }, [planMarkdown]);

  const handleSavePlan = async () => {
    setSavingPlan(true);
    try {
      await onSavePlan(planDraft);
      setEditingPlan(false);
      setRemotePlanChanged(false);
    } finally {
      setSavingPlan(false);
    }
  };


  return (
    <aside
      className="flex h-full w-full sm:w-[380px] lg:w-[400px] shrink-0 flex-col"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderLeft: '1px solid var(--border-subtle)',
      }}
      aria-label="Shared plan"
    >
      {/* Top Tabs Bar */}
      <div
        className="shrink-0"
        style={{
          borderBottom: '1px solid var(--border-subtle)',
          paddingTop: 'env(safe-area-inset-top)',
        }}
      >
        <div className="flex h-12 items-center justify-between px-3">
        <h2 className="inline-flex items-center gap-1.5 px-1 text-xs font-semibold">
          <FileText className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Plan
        </h2>

        <button
          type="button"
          onClick={onCollapse}
          className="rounded-md p-1.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="Collapse panel"
          aria-label="Collapse panel"
        >
          <PanelRightClose className="h-4 w-4" strokeWidth={1.75} />
        </button>
        </div>
      </div>

      {/* PLAN */}
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className="flex items-center justify-between gap-2 px-3.5 py-2"
            style={{ borderBottom: '1px solid var(--border-subtle)' }}
          >
            <span
              className="text-[11px] tabular-nums truncate"
              style={{ color: 'var(--text-muted)' }}
            >
              {planUpdatedAt
                ? `Synced ${formatRelativeTime(planUpdatedAt)}`
                : 'Pinned Markdown plan'}
            </span>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  onPromotePlan(editingPlan ? planDraft : planMarkdown)
                }
                disabled={!(editingPlan ? planDraft : planMarkdown).trim()}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                style={{
                  border: '1px solid var(--border-subtle)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                }}
                title="Write this plan to your Obsidian Vault"
              >
                <BookUp className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Promote to Obsidian</span>
              </button>

              {!editingPlan ? (
                <button
                  type="button"
                  onClick={() => {
                    setPlanDraft(planMarkdown);
                    setEditingPlan(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <Edit3 className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Edit</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setPlanDraft(planMarkdown);
                      setEditingPlan(false);
                      setRemotePlanChanged(false);
                    }}
                    className="rounded-md px-2 py-1 text-xs transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSavePlan()}
                    disabled={savingPlan}
                    className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{savingPlan ? 'Saving...' : 'Save'}</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {remotePlanChanged && editingPlan && (
            <div
              className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderBottom: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <span>An agent updated the plan while you were editing.</span>
              <button
                type="button"
                onClick={() => {
                  setPlanDraft(planMarkdown);
                  setRemotePlanChanged(false);
                }}
                className="underline font-medium shrink-0 cursor-pointer"
              >
                Load latest
              </button>
            </div>
          )}

          {editingPlan ? (
            <div
              className="flex flex-1 flex-col p-3"
              style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            >
              <label htmlFor="plan-editor" className="sr-only">
                Plan Markdown
              </label>
              <textarea
                id="plan-editor"
                value={planDraft}
                onChange={(e) => setPlanDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                    e.preventDefault();
                    void handleSavePlan();
                  }
                }}
                placeholder="# Shared Plan&#10;&#10;Outline architecture, open questions, and milestones..."
                className="h-full w-full flex-1 resize-none rounded-lg p-3 font-mono text-[13px] leading-relaxed focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <span
                className="mt-1.5 text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                Markdown supported · Cmd/Ctrl+S to save
              </span>
            </div>
          ) : (
            <div
              className="flex-1 overflow-y-auto px-4 py-3.5"
              style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
            >
              {planMarkdown.trim() ? (
                <MarkdownView
                  content={planMarkdown}
                  isDark={isDark}
                  onToggleTask={(next) => {
                    void onSavePlan(next).catch(() => {});
                  }}
                />
              ) : (
                <div
                  className="rounded-lg p-4 text-xs leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  No shared plan yet. Click <strong>Edit</strong> above or ask a
                  connected agent to call{' '}
                  <code className="font-mono">
                    update_plan("{room?.slug ?? 'general'}", ...)
                  </code>
                  .
                </div>
              )}
            </div>
          )}
        </div>

    </aside>
  );
}
