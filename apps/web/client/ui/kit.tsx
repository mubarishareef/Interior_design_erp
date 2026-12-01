import {
  cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useMemo, useRef, useState,
  type ReactElement, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { aed, parseAed, titleCase } from '../lib/fmt';
import { Icon, type IconName } from './Icon';

export { Icon };
export type { IconName };

/* ------------------------------------------------------------------ buttons & badges */
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; icon?: IconName; loading?: boolean };
export function Button({ variant = 'secondary', size = 'md', icon, loading, children, className = '', disabled, ...rest }: BtnProps) {
  return (
    <button type="button" {...rest} disabled={disabled || loading} className={`btn ${variant} ${size === 'sm' ? 'sm' : ''} ${!children ? 'icon-only' : ''} ${className}`}>
      {loading ? <span className="spin" /> : icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  );
}

export function LinkButton({ to, variant = 'secondary', size = 'md', icon, children }: { to: string; variant?: BtnProps['variant']; size?: 'sm' | 'md'; icon?: IconName; children: ReactNode }) {
  return (
    <Link to={to} className={`btn ${variant} ${size === 'sm' ? 'sm' : ''}`}>
      {icon && <Icon name={icon} />}
      {children}
    </Link>
  );
}

export type Tone = 'neutral' | 'green' | 'red' | 'blue' | 'yellow' | 'accent';
export const Badge = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => <span className={`badge ${tone === 'neutral' ? '' : tone}`}>{children}</span>;

const STATUS: Record<string, Tone> = {
  draft: 'neutral', sent: 'blue', converted: 'accent', posted: 'green', paid: 'green', void: 'red', active: 'green', inactive: 'neutral',
  locked: 'yellow', closed: 'neutral', open: 'green', completed: 'blue', on_hold: 'yellow', cancelled: 'red', maintenance: 'yellow', sold: 'neutral',
};
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS[status] ?? 'neutral'}>{titleCase(status)}</Badge>;

/* ------------------------------------------------------------------ layout bits */
export function PageHeader({ title, sub, actions, crumbs }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; crumbs?: { to?: string; label: string }[] }) {
  return (
    <div className="page-head">
      <div>
        {crumbs && (
          <div className="crumbs">
            {crumbs.map((c, i) => (
              <span key={i} className="row gap-4" style={{ gap: 6 }}>
                {c.to ? <Link to={c.to}>{c.label}</Link> : <span>{c.label}</span>}
                {i < crumbs.length - 1 && <Icon name="right" size={12} />}
              </span>
            ))}
          </div>
        )}
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      {actions && <div className="row wrap no-print">{actions}</div>}
    </div>
  );
}

export const Card = ({ children, className = '', flush }: { children: ReactNode; className?: string; flush?: boolean }) => <div className={`card ${flush ? 'flush' : ''} ${className}`}>{children}</div>;

export function Stat({ label, value, hint, to, tone }: { label: string; value: ReactNode; hint?: ReactNode; to?: string; tone?: 'neg' | 'pos' }) {
  const inner = (
    <div className={`stat ${to ? 'link' : ''}`}>
      <div className="label">{label}</div>
      <div className={`value ${tone ?? ''}`}>{value}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
  return to ? <Link to={to}>{inner}</Link> : inner;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="display">{title}</div>
      {children && <div>{children}</div>}
      {action && <div className="mt-16">{action}</div>}
    </div>
  );
}

export const Spinner = () => <div className="empty"><span className="spin" /></div>;
export const Notice = ({ tone, children }: { tone?: 'warn' | 'bad' | 'good'; children: ReactNode }) => <div className={`notice ${tone ?? ''}`}>{children}</div>;
export const ErrorNote = ({ error }: { error: string | null }) => (error ? <Notice tone="bad">{error}</Notice> : null);

export function Loading({ q, children }: { q: { loading: boolean; error: string | null; data: any }; children: ReactNode }) {
  if (q.loading && !q.data) return <Spinner />;
  if (q.error) return <Notice tone="bad">{q.error}</Notice>;
  return <>{children}</>;
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} className={`tab ${value === t.id ? 'on' : ''}`} onClick={() => onChange(t.id)}>
          {t.label}{t.count !== undefined && <span className="faint"> {t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  return <div className="seg">{options.map((o) => <button key={o.id} className={value === o.id ? 'on' : ''} onClick={() => onChange(o.id)}>{o.label}</button>)}</div>;
}

/* ------------------------------------------------------------------ money */
export function Money({ v, parens, blank, tone }: { v: number | null | undefined; parens?: boolean; blank?: boolean; tone?: boolean }) {
  const s = aed(v, { parens, blank });
  return <span className={`num ${tone && (v ?? 0) < 0 ? 'neg' : ''}`}>{s}</span>;
}

/* ------------------------------------------------------------------ form controls */
export function Field({ label, hint, error, children, className = '' }: { label?: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  const id = useId();
  // link the label to a single input/select child so clicking the label focuses it and screen readers announce it
  const child = isValidElement(children) ? cloneElement(children as ReactElement<any>, { id: (children.props as any).id ?? id }) : children;
  return (
    <div className={`field ${className}`}>
      {label && <label htmlFor={isValidElement(children) ? ((children.props as any).id ?? id) : undefined}>{label}</label>}
      {child}
      {hint && !error && <div className="hint">{hint}</div>}
      {error && <div className="err">{error}</div>}
    </div>
  );
}
export const Input = ({ className = '', ...p }: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={`input ${className}`} />;
export const TextArea = ({ className = '', ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={`input ${className}`} />;
export const Select = ({ className = '', children, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={`input ${className}`}>{children}</select>;
export const DateInput = (p: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) => <Input {...p} type="date" />;
export const Check = ({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) => (
  <label className="check"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {label}</label>
);

/** AED amount box. `value` and `onChange` use whole fils. */
export function MoneyInput({ value, onChange, className = '', ...rest }: { value: number | null; onChange: (fils: number | null) => void; className?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value === null ? '' : aed(value).replace(/,/g, ''));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) { last.current = value; setText(value === null ? '' : aed(value).replace(/,/g, '')); }
  }, [value]);
  return (
    <input
      {...rest} inputMode="decimal" className={`input num ${className}`} value={text}
      onChange={(e) => {
        setText(e.target.value);
        const v = parseAed(e.target.value);
        if (v !== null && Number.isNaN(v)) return;
        last.current = v; onChange(v);
      }}
      onBlur={() => { if (last.current !== null) setText(aed(last.current).replace(/,/g, '')); }}
    />
  );
}

export interface Option { id: string; label: string; sub?: string }
/** Searchable pick-list (customers, accounts, projects...). */
export function Combobox({ value, onChange, options, placeholder = 'Select...', allowClear, disabled, className = '', id }: {
  value: string | null | undefined; onChange: (id: string | null) => void; options: Option[]; placeholder?: string; allowClear?: boolean; disabled?: boolean; className?: string; id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.id === value);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (t ? options.filter((o) => `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(t)) : options).slice(0, 80);
  }, [q, options]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const pick = (id: string | null) => { onChange(id); setOpen(false); setQ(''); };
  return (
    <div className={`combo ${className}`} ref={ref}>
      <input
        id={id} className="input" disabled={disabled} placeholder={selected ? '' : placeholder}
        value={open ? q : selected ? selected.label : ''}
        onFocus={() => { setOpen(true); setQ(''); setIdx(0); }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); setIdx(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, list.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
          else if (e.key === 'Enter' && open && list[idx]) { e.preventDefault(); pick(list[idx].id); }
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && (
        <div className="combo-list" role="listbox">
          {allowClear && value && <div className="combo-item muted" onMouseDown={(e) => { e.preventDefault(); pick(null); }}>Clear selection</div>}
          {list.map((o, i) => (
            <div key={o.id} role="option" aria-selected={o.id === value} className={`combo-item ${i === idx ? 'on' : ''}`} onMouseDown={(e) => { e.preventDefault(); pick(o.id); }}>
              <span>{o.label}</span>{o.sub && <span className="sub">{o.sub}</span>}
            </div>
          ))}
          {list.length === 0 && <div className="combo-item muted">Nothing matches</div>}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ tables */
export interface Col<T> { key: string; header: ReactNode; render?: (row: T, i: number) => ReactNode; align?: 'r' | 'c'; width?: number | string; className?: string }
export function Table<T>({ cols, rows, rowKey, onRowClick, empty, dense, footer, rowClass }: {
  cols: Col<T>[]; rows: T[]; rowKey: (r: T, i: number) => string; onRowClick?: (r: T) => void; empty?: ReactNode; dense?: boolean; footer?: ReactNode; rowClass?: (r: T) => string | undefined;
}) {
  if (rows.length === 0 && empty) return <>{empty}</>;
  return (
    <div className="table-wrap">
      <table className={`t ${dense ? 'dense' : ''}`}>
        <thead><tr>{cols.map((c) => <th key={c.key} className={c.align === 'r' ? 'r' : c.align === 'c' ? 'center' : ''} style={{ width: c.width }}>{c.header}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey(r, i)} className={`${onRowClick ? 'click' : ''} ${rowClass?.(r) ?? ''}`} onClick={onRowClick ? () => onRowClick(r) : undefined}>
              {cols.map((c) => (
                <td key={c.key} className={`${c.align === 'r' ? 'r' : c.align === 'c' ? 'center' : ''} ${c.className ?? ''}`}>
                  {c.render ? c.render(r, i) : String((r as any)[c.key] ?? '')}
                </td>
              ))}
            </tr>
          ))}
          {footer}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ modals */
export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', h);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', h); document.body.style.overflow = prev; };
  }, [onClose]);
  // Drawn into <body>, not inside the page: a page that is animating (or has any transform) becomes the reference frame for
  // position:fixed, so on a tall page the dialog used to open far above the visible screen.
  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="modal-head"><h3>{title}</h3><Button variant="ghost" icon="x" onClick={onClose} aria-label="Close" /></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Confirm (optionally with a required reason — used for voids, reopening periods...). */
export function ReasonModal({ title, message, confirmLabel = 'Confirm', danger, askReason, onConfirm, onClose }: {
  title: string; message?: ReactNode; confirmLabel?: string; danger?: boolean; askReason?: boolean; onConfirm: (reason: string) => Promise<unknown> | unknown; onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await onConfirm(reason.trim()); onClose(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button variant={danger ? 'danger' : 'primary'} loading={busy} disabled={askReason && reason.trim().length < 3} onClick={go}>{confirmLabel}</Button>
    </>}>
      <div className="col">
        {message && <div>{message}</div>}
        {askReason && <Field label="Reason (kept in the audit log)"><TextArea autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        <ErrorNote error={err} />
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ toasts */
type Toast = { id: number; text: string; err?: boolean };
const ToastCtx = createContext<{ ok: (t: string) => void; error: (t: string) => void }>({ ok: () => {}, error: () => {} });
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((text: string, err = false) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, { id, text, err }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), err ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={{ ok: (t) => push(t), error: (t) => push(t, true) }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast ${t.err ? 'err' : ''}`}><Icon name={t.err ? 'alert' : 'check'} />{t.text}</div>)}</div>
    </ToastCtx.Provider>
  );
}
