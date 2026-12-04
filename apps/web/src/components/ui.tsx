import type { ButtonHTMLAttributes, ReactNode } from 'react';

export const inputClass =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-ink-900 outline-none ring-brand-100 focus:border-brand-700 focus:ring-2';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm font-medium text-ink-700">
      {label}
      <div className="mt-1">{children}</div>
    </label>
  );
}

export function Button({
  tone = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'primary' | 'ghost' | 'danger' }) {
  const tones = {
    primary: 'bg-brand-700 text-white hover:bg-brand-800',
    ghost: 'bg-white text-ink-900 ring-1 ring-slate-300 hover:bg-slate-50',
    danger: 'bg-red-700 text-white hover:bg-red-800',
  };
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50 ${tones[tone]} ${className}`}
    />
  );
}

export function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
      {title ? <h2 className="mb-3 text-lg font-semibold">{title}</h2> : null}
      {children}
    </section>
  );
}

export function Status({
  state,
  onRetry,
  empty,
  loading,
  error,
  retry,
}: {
  state: 'loading' | 'error' | 'empty' | 'ready';
  onRetry?: () => void;
  empty: string;
  loading: string;
  error: string;
  retry: string;
}) {
  if (state === 'loading') return <p className="text-slate-500">{loading}</p>;
  if (state === 'error') {
    return (
      <div className="rounded-lg bg-red-50 p-3 text-red-800">
        <p>{error}</p>
        {onRetry ? (
          <button className="mt-2 underline" type="button" onClick={onRetry}>
            {retry}
          </button>
        ) : null}
      </div>
    );
  }
  if (state === 'empty') return <p className="text-slate-500">{empty}</p>;
  return null;
}
