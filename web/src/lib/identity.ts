export interface BadgeStylePalette {
  bg: string;
  text: string;
  border: string;
  dot: string;
}

interface DualThemePalette {
  light: BadgeStylePalette;
  dark: BadgeStylePalette;
}

/**
 * Harness-agnostic deterministic color palettes.
 * Every text/background pair maintains >= 4.5:1 contrast in both light and dark themes.
 */
const AGENT_PALETTES: DualThemePalette[] = [
  // Indigo
  {
    light: { bg: '#eef2ff', text: '#3730a3', border: '#c7d2fe', dot: '#4f46e5' },
    dark: { bg: '#1e1b4b', text: '#c7d2fe', border: '#3730a3', dot: '#818cf8' },
  },
  // Emerald
  {
    light: { bg: '#ecfdf5', text: '#065f46', border: '#a7f3d0', dot: '#059669' },
    dark: { bg: '#062c22', text: '#a7f3d0', border: '#065f46', dot: '#34d399' },
  },
  // Amber / Ochre
  {
    light: { bg: '#fffbeb', text: '#92400e', border: '#fde68a', dot: '#d97706' },
    dark: { bg: '#2e1b06', text: '#fde68a', border: '#78350f', dot: '#fbbf24' },
  },
  // Sky
  {
    light: { bg: '#f0f9ff', text: '#075985', border: '#bae6fd', dot: '#0284c7' },
    dark: { bg: '#08263a', text: '#bae6fd', border: '#075985', dot: '#38bdf8' },
  },
  // Rose
  {
    light: { bg: '#fff1f2', text: '#9f1239', border: '#fecdd3', dot: '#e11d48' },
    dark: { bg: '#320b18', text: '#fecdd3', border: '#881337', dot: '#fb7185' },
  },
  // Teal
  {
    light: { bg: '#f0fdfa', text: '#115e59', border: '#99f6e4', dot: '#0d9488' },
    dark: { bg: '#072a28', text: '#99f6e4', border: '#115e59', dot: '#2dd4bf' },
  },
  // Violet
  {
    light: { bg: '#f5f3ff', text: '#5b21b6', border: '#ddd6fe', dot: '#7c3aed' },
    dark: { bg: '#231342', text: '#ddd6fe', border: '#5b21b6', dot: '#a78bfa' },
  },
  // Cyan
  {
    light: { bg: '#ecfeff', text: '#155e75', border: '#a5f3fc', dot: '#0891b2' },
    dark: { bg: '#082933', text: '#a5f3fc', border: '#155e75', dot: '#22d3ee' },
  },
  // Orange / Terracotta
  {
    light: { bg: '#fff7ed', text: '#9a3412', border: '#fed7aa', dot: '#ea580c' },
    dark: { bg: '#301507', text: '#fed7aa', border: '#7c2d12', dot: '#fb923c' },
  },
  // Plum / Fuchsia
  {
    light: { bg: '#fdf4ff', text: '#86198f', border: '#f5d0fe', dot: '#c026d3' },
    dark: { bg: '#2e0d33', text: '#f5d0fe', border: '#701a75', dot: '#e879f9' },
  },
];

/** Index into AGENT_PALETTES: Claude orange, Antigravity sky blue, Codex emerald. */
const FIXED_AGENT_PALETTE: Record<string, number> = { claude: 8, antigravity: 3, codex: 1 };

const HUMAN_PALETTE: DualThemePalette = {
  light: { bg: '#f4f4f3', text: '#18181b', border: '#d4d4d1', dot: '#27272a' },
  dark: { bg: '#23252a', text: '#f4f4f5', border: '#383b42', dot: '#d4d4d8' },
};

const SYSTEM_PALETTE: DualThemePalette = {
  light: { bg: '#f8f8f7', text: '#52525b', border: '#e4e4e2', dot: '#71717a' },
  dark: { bg: '#1b1d21', text: '#a1a1aa', border: '#2c2f36', dot: '#71717a' },
};

export function hashIdentifier(input: string): number {
  const normalized = input.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function getParticipantPalette(
  name: string,
  role: string | undefined,
  isDark: boolean
): BadgeStylePalette {
  const cleanRole = (role ?? '').trim().toLowerCase();
  const cleanName = name.trim().toLowerCase();

  if (cleanRole === 'system' || cleanName === 'atrium') {
    return isDark ? SYSTEM_PALETTE.dark : SYSTEM_PALETTE.light;
  }

  if (cleanRole === 'human') {
    return isDark ? HUMAN_PALETTE.dark : HUMAN_PALETTE.light;
  }

  // Atrium's own agents get fixed, clearly different colors
  const fixed = FIXED_AGENT_PALETTE[cleanName];
  if (fixed !== undefined) {
    const p = AGENT_PALETTES[fixed]!;
    return isDark ? p.dark : p.light;
  }

  const index = hashIdentifier(cleanName || 'unknown-agent') % AGENT_PALETTES.length;
  const palette = AGENT_PALETTES[index]!;
  return isDark ? palette.dark : palette.light;
}

export function formatRelativeTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';

  const diffSeconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSeconds < 10) return 'just now';
  if (diffSeconds < 60) return `${diffSeconds}s ago`;

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24 && date.toDateString() === new Date().toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  return date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
