import React, { type ButtonHTMLAttributes, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { safeLinkUrl, type Comment, type Translate } from './api';

export function Badge({ tone, children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge tone-${tone || 'neutral'}`}>{children}</span>;
}

export function Banner({ kind, role, children }: { kind: 'warn' | 'error' | 'ok'; role?: 'status' | 'alert'; children: ReactNode }) {
  return (
    <div className={`banner banner-${kind}`} role={role}>
      {children}
    </div>
  );
}

export function ActionButton({ busy = false, busyChildren, children, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; busyChildren?: ReactNode }) {
  return (
    <button type={type} {...props}>
      {busy && busyChildren !== undefined ? busyChildren : children}
    </button>
  );
}

const mdComponents: Components = {
  a: ({ href, children }) => {
    const url = safeLinkUrl(href);
    return url ? (
      <a href={url} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    );
  },
  img: ({ src, alt }) => {
    const url = safeLinkUrl(typeof src === 'string' ? src : '');
    return url ? (
      <a href={url} target="_blank" rel="noreferrer">
        {alt || url}
      </a>
    ) : (
      <>{alt || ''}</>
    );
  },
  table: ({ children }) => (
    <div className="md-table-wrap">
      <table>{children}</table>
    </div>
  )
};

export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className ? `md ${className}` : 'md'}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={mdComponents}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

export function CommentLocation({ comment, t, fallback }: { comment: Comment; t: Translate; fallback?: string }) {
  const label = `${comment.path || ''}${comment.line != null ? `:${comment.line}` : ''}`;
  if (!label) return fallback ? <span className="meta">{fallback}</span> : null;
  const url = safeLinkUrl(comment.fileUrl);
  return url ? (
    <a className="link" href={url} target="_blank" rel="noreferrer" title={t('openFile')}>
      {label}
    </a>
  ) : (
    <span className="meta">{label}</span>
  );
}
