import { ChevronRight } from 'lucide-react';
import type { TurnDetails } from '../types';

/** One-line summary of the steps, e.g. "read 3 files, 1 web search". */
function summarize(d: TurnDetails): string {
  if (d.steps.length === 0) return 'no tools used';
  const counts = new Map<string, number>();
  for (const s of d.steps) counts.set(s.tool, (counts.get(s.tool) ?? 0) + 1);
  const parts = [...counts].map(([tool, n]) => {
    if (tool === 'read') return `read ${n} file${n === 1 ? '' : 's'}`;
    if (tool === 'web search') return `${n} web search${n === 1 ? '' : 'es'}`;
    return n === 1 ? tool : `${tool} ×${n}`;
  });
  const failed = d.steps.filter((s) => !s.ok).length;
  return `${parts.join(', ')}${failed ? ` (${failed} blocked or failed)` : ''}`;
}

/**
 * "Details" under a room agent's answer: what Atrium gave it and what it did
 * (files read, searches). A native <details>, so it works with the keyboard,
 * screen readers and taps without extra state.
 */
export function TurnDetailsView({ details }: { details: TurnDetails }) {
  return (
    <details className="group/details mt-1.5 pl-0.5 text-xs sm:text-[11px]" style={{ color: 'var(--text-muted)' }}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded px-1 py-0.5 hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="h-3 w-3 shrink-0 transition-transform group-open/details:rotate-90"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <span>
          Details · {summarize(details)} · {details.seconds} s
        </span>
      </summary>
      <div className="mt-1 space-y-1 pl-4" style={{ color: 'var(--text-secondary)' }}>
        {details.context.length > 0 && <p>Given: {details.context.join(' · ')}</p>}
        {details.steps.length > 0 && (
          <ol className="space-y-0.5">
            {details.steps.map((s, i) => (
              <li key={i} className="flex min-w-0 gap-1.5">
                <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>
                  {s.tool}
                </span>
                <span className="min-w-0 break-words font-mono" style={s.ok ? undefined : { textDecoration: 'line-through' }}>
                  {s.detail || '—'}
                </span>
                {!s.ok && <span className="shrink-0">(blocked or failed)</span>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}
