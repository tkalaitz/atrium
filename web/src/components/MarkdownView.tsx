import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import { getParticipantPalette } from '../lib/identity';

interface MarkdownViewProps {
  content: string;
  isDark: boolean;
  onMentionClick?: (handle: string) => void;
  /** Makes `- [ ]` checkboxes tappable: called with the Markdown with that box toggled. */
  onToggleTask?: (nextMarkdown: string) => void;
}

const TASK_BOX = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/;

/** Toggles the task checkbox on a 1-based source line, or returns null if there is none. */
export function toggleTaskLine(markdown: string, line: number): string | null {
  const lines = markdown.split('\n');
  const src = lines[line - 1];
  if (src === undefined || !TASK_BOX.test(src)) return null;
  lines[line - 1] = src.replace(TASK_BOX, (_m, a: string, mark: string, b: string) => `${a}${mark === ' ' ? 'x' : ' '}${b}`);
  return lines.join('\n');
}

const MENTION_SPLIT_REGEX =
  /((?:^|(?<=[\s([{"'<,:;]))@(?:[a-zA-Z0-9][a-zA-Z0-9._-]{0,38}[a-zA-Z0-9]|[a-zA-Z0-9])(?=$|[\s)\]}"'>.,:;!?]))/g;

function renderTextWithMentions(
  text: string,
  isDark: boolean,
  onMentionClick?: (handle: string) => void
): React.ReactNode {
  if (!text.includes('@')) return text;

  const parts = text.split(MENTION_SPLIT_REGEX);
  if (parts.length === 1) return text;

  return parts.map((part, idx) => {
    if (part.startsWith('@') && part.length >= 2) {
      const bare = part.slice(1);
      const palette = getParticipantPalette(bare, 'agent', isDark);
      return (
        <button
          key={idx}
          type="button"
          data-compact-touch=""
          onClick={() => onMentionClick?.(bare)}
          className="inline-flex items-center rounded px-1.5 py-0.2 text-[0.86em] font-medium align-baseline transition-opacity hover:opacity-85 cursor-pointer"
          style={{
            backgroundColor: palette.bg,
            color: palette.text,
            border: `1px solid ${palette.border}`,
          }}
          title={`Mention ${part}`}
        >
          {part}
        </button>
      );
    }
    return part;
  });
}

function decorateChildrenWithMentions(
  children: React.ReactNode,
  isDark: boolean,
  onMentionClick?: (handle: string) => void
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child === 'string') {
      return renderTextWithMentions(child, isDark, onMentionClick);
    }
    return child;
  });
}

function extractPlainText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractPlainText).join('');
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractPlainText(node.props.children);
  }
  return '';
}

function PreCodeBlock({ children }: { children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);

  let language = '';
  if (React.isValidElement<{ className?: string }>(children)) {
    const cls = children.props.className ?? '';
    const match = cls.match(/language-([a-zA-Z0-9_-]+)/);
    if (match?.[1]) {
      language = match[1];
    }
  }

  const handleCopy = async () => {
    const raw = extractPlainText(children).replace(/\n$/, '');
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      className="my-2.5 overflow-hidden rounded-lg"
      style={{
        backgroundColor: 'var(--code-bg)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <div
        className="flex items-center justify-between px-3 py-1.5 text-[11px]"
        style={{
          borderBottom: '1px solid var(--border-subtle)',
          color: 'var(--text-muted)',
        }}
      >
        <span className="font-mono">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          {copied ? (
            <>
              <Check className="h-3 w-3" strokeWidth={1.75} />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" strokeWidth={1.75} />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto p-3 text-[13px] leading-relaxed font-mono">
        {children}
      </pre>
    </div>
  );
}

export function MarkdownView({
  content,
  isDark,
  onMentionClick,
  onToggleTask,
}: MarkdownViewProps) {
  return (
    <div className="atrium-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          pre: ({ children }) => <PreCodeBlock>{children}</PreCodeBlock>,
          p: ({ children }) => (
            <p>{decorateChildrenWithMentions(children, isDark, onMentionClick)}</p>
          ),
          li: ({ children, node, ...props }) => {
            const line = node?.position?.start.line;
            const kids =
              onToggleTask && line
                ? React.Children.map(children, (child) =>
                    React.isValidElement<React.InputHTMLAttributes<HTMLInputElement>>(child) &&
                    child.type === 'input' &&
                    child.props.type === 'checkbox'
                      ? React.cloneElement(child, {
                          disabled: false,
                          readOnly: false,
                          className: 'cursor-pointer',
                          'aria-label': child.props.checked ? 'Mark as not done' : 'Mark as done',
                          onChange: () => {
                            const next = toggleTaskLine(content, line);
                            if (next !== null) onToggleTask(next);
                          },
                        })
                      : child,
                  )
                : children;
            return <li {...props}>{decorateChildrenWithMentions(kids, isDark, onMentionClick)}</li>;
          },
          a: ({ href, children }) => (
            <a href={href} data-compact-touch="" target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="atrium-table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
