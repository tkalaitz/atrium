import { Activity } from 'lucide-react';
import { getParticipantPalette } from '../lib/identity';

interface AgentBadgeProps {
  name: string;
  role?: string;
  isDark: boolean;
  showRole?: boolean;
  connected?: boolean;
  compact?: boolean;
  /** Shows an ear: a message here that mentions this agent wakes it. */
  listening?: boolean;
}

export function AgentBadge({
  name,
  role,
  isDark,
  showRole = true,
  connected,
  compact = false,
  listening = false,
}: AgentBadgeProps) {
  const palette = getParticipantPalette(name, role, isDark);
  const normalizedRole = role?.trim();
  const displayRole =
    showRole &&
    normalizedRole &&
    normalizedRole.toLowerCase() !== 'human' &&
    normalizedRole.toLowerCase() !== name.trim().toLowerCase()
      ? normalizedRole
      : null;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md font-medium leading-none select-none ${
        compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-1 text-xs'
      }`}
      style={{
        backgroundColor: palette.bg,
        color: palette.text,
        border: `1px solid ${palette.border}`,
      }}
    >
      {connected !== undefined ? (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{
            backgroundColor: connected ? '#10b981' : palette.dot,
            opacity: connected ? 1 : 0.45,
          }}
          aria-hidden="true"
        />
      ) : (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: palette.dot }}
          aria-hidden="true"
        />
      )}
      <span className="truncate max-w-[140px]">{name}</span>
      {listening && (
        <Activity
          className="h-3 w-3 shrink-0"
          strokeWidth={2}
          aria-label="working"
        />
      )}
      {displayRole && (
        <span
          className="opacity-75 font-normal truncate max-w-[110px]"
          style={{ borderLeft: `1px solid ${palette.border}`, paddingLeft: '0.375rem' }}
        >
          {displayRole}
        </span>
      )}
    </span>
  );
}
