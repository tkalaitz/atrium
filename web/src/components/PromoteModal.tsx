import React, { useEffect, useState } from 'react';
import { AlertCircle, BookUp, Check, FolderOpen, X } from 'lucide-react';
import { api } from '../lib/api';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { AtriumSettings, PromoteDraft } from '../types';

interface PromoteModalProps {
  draft: PromoteDraft | null;
  roomSlug: string;
  settings: AtriumSettings | null;
  onClose: () => void;
  onOpenSettings: () => void;
  onPublished: (relativePath: string) => void;
}

function sanitizeClientFilename(input: string): string {
  const withoutExt = input.trim().replace(/\.md$/i, '');
  const cleaned = withoutExt
    .replace(/[/\\:*?"<>|]/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 120);
  return `${cleaned || 'Atrium Note'}.md`;
}

export function PromoteModal({
  draft,
  roomSlug,
  settings,
  onClose,
  onOpenSettings,
  onPublished,
}: PromoteModalProps) {
  const [title, setTitle] = useState('');
  const [filename, setFilename] = useState('');
  const [filenameTouched, setFilenameTouched] = useState(false);
  const [subfolder, setSubfolder] = useState('');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!draft) return;
    setTitle(draft.title);
    setFilename(draft.filename);
    setFilenameTouched(false);
    setSubfolder(draft.subfolder);
    setContent(draft.content);
    setError(null);
  }, [draft]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (draft) {
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
  }, [draft, onClose]);

  const dialogRef = useDialogFocus<HTMLDivElement>(!!draft);

  if (!draft) return null;

  const cleanSub = subfolder.trim().replace(/^[/\\]+|[/\\]+$/g, '');
  const previewFile = sanitizeClientFilename(filename || title);
  const previewRelPath = cleanSub ? `${cleanSub}/${previewFile}` : previewFile;

  const handleTitleChange = (val: string) => {
    setTitle(val);
    if (!filenameTouched) {
      setFilename(val);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await api.publishToVault(roomSlug, {
        title: title.trim(),
        filename: filename.trim() || title.trim(),
        subfolder: cleanSub,
        content,
      });
      onPublished(result.relative_path);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to write note');
    } finally {
      setSubmitting(false);
    }
  };

  const vaultReady = Boolean(settings?.vaultConfigured && settings?.vaultExists);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="promote-modal-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          boxShadow: '0 18px 40px -12px rgba(0, 0, 0, 0.32)',
        }}
      >
        <div
          className="flex items-center justify-between px-4 py-3"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <BookUp className="h-4 w-4" strokeWidth={1.75} />
            <h2 id="promote-modal-title" className="text-sm font-semibold">
              Promote to Obsidian
            </h2>
            <span
              className="rounded px-1.5 py-0.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {draft.sourceLabel}
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="Close modal"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 space-y-3.5">
          {!vaultReady && (
            <div
              className="flex items-center justify-between gap-2 rounded-lg p-3 text-xs"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <span className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-500" strokeWidth={1.75} />
                <span>
                  Obsidian Vault path is missing or not found. Configure it in Settings first.
                </span>
              </span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                className="underline font-medium shrink-0 cursor-pointer"
              >
                Open Settings
              </button>
            </div>
          )}

          {error && (
            <div
              className="rounded-lg p-2.5 text-xs text-red-600 dark:text-red-400"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="promote-title"
                className="mb-1 block text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                Note Title (YAML frontmatter)
              </label>
              <input
                id="promote-title"
                type="text"
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                required
                className="w-full rounded-md px-2.5 py-1.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div>
              <label
                htmlFor="promote-subfolder"
                className="mb-1 block text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                Vault Subfolder
              </label>
              <input
                id="promote-subfolder"
                type="text"
                value={subfolder}
                onChange={(e) => setSubfolder(e.target.value)}
                placeholder="Atrium"
                className="w-full rounded-md px-2.5 py-1.5 font-mono text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="promote-filename"
              className="mb-1 block text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Filename
            </label>
            <input
              id="promote-filename"
              type="text"
              value={filename}
              onChange={(e) => {
                setFilenameTouched(true);
                setFilename(e.target.value);
              }}
              className="w-full rounded-md px-2.5 py-1.5 font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <p
              className="mt-1.5 flex items-center gap-1.5 font-mono text-[11px] truncate"
              style={{ color: 'var(--text-muted)' }}
              title={previewRelPath}
            >
              <FolderOpen className="h-3 w-3 shrink-0" strokeWidth={1.75} />
              <span>Target: {previewRelPath}</span>
            </p>
          </div>

          <div>
            <label
              htmlFor="promote-body"
              className="mb-1 block text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Markdown Body (YAML frontmatter with title, room, date, and authors is prepended automatically)
            </label>
            <textarea
              id="promote-body"
              rows={8}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              required
              className="w-full resize-y rounded-lg p-2.5 font-mono text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div
            className="flex items-center justify-end gap-2 pt-2"
            style={{ borderTop: '1px solid var(--border-subtle)' }}
          >
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-xs transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!vaultReady || !title.trim() || !content.trim() || submitting}
              className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-opacity disabled:opacity-45 cursor-pointer"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{submitting ? 'Writing...' : 'Write to Vault'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
