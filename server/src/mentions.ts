/**
 * Extracts @handles from Markdown text while ignoring fenced code blocks,
 * inline code spans, and email addresses.
 * Returns normalized `@handle` strings (e.g. `["@claude", "@antigravity"]`).
 */
export function parseMentions(markdown: string): string[] {
  if (!markdown) return [];

  // Strip code and quotes before scanning for @mentions
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/(`+)[^`\n]*?\1/g, ' ')
    // Quoted text isn't addressing anyone: blockquotes and "quoted" spans
    .replace(/^\s*>.*$/gm, ' ')
    // "Handoff @claude: ..." addresses a working session, not the room agent
    .replace(/^[ \t*_-]*handoff\s+\**@[a-z0-9._-]+\**\s*[:\u2014-].*$/gim, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    .replace(/\u201c[^\u201d\n]*\u201d/g, ' ');

  const regex = /(?:^|(?<=[\s([{"'<,:;]))@([a-zA-Z0-9][a-zA-Z0-9._-]{0,38}[a-zA-Z0-9]|[a-zA-Z0-9])(?=$|[\s)\]}"'>.,:;!?])/g;

  const seen = new Set<string>();
  const mentions: string[] = [];

  for (const match of stripped.matchAll(regex)) {
    const rawHandle = match[1];
    if (!rawHandle) continue;
    const key = rawHandle.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      mentions.push(`@${rawHandle}`);
    }
  }

  return mentions;
}

export function slugifyRoomName(input: string): string {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'room';
}
