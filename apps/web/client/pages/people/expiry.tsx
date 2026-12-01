import { daysUntil, fmtDate } from '../../lib/fmt';
import { Badge, type Tone } from '../../ui/kit';

export function expiryTone(days: number | null): Tone {
  if (days === null) return 'neutral';
  if (days <= 7) return 'red';
  if (days <= 30) return 'yellow';
  return 'green';
}

export function expiryLabel(days: number | null): string {
  if (days === null) return 'No date';
  if (days < 0) return `Expired ${-days}d ago`;
  if (days === 0) return 'Expires today';
  return `${days} days left`;
}

/** Date plus a coloured badge: red = within 7 days or expired, yellow = within 30 days. */
export function ExpiryBadge({ date, hideDate }: { date?: string | null; hideDate?: boolean }) {
  if (!date) return <span className="faint">Not set</span>;
  const d = daysUntil(date);
  return (
    <span className="row nowrap" style={{ gap: 8 }}>
      {!hideDate && <span>{fmtDate(date)}</span>}
      <Badge tone={expiryTone(d)}>{expiryLabel(d)}</Badge>
    </span>
  );
}

/** The soonest of several dates (for a "nearest expiry" column). */
export function nearest(dates: (string | null | undefined)[]): string | null {
  const real = dates.filter((x): x is string => !!x);
  if (!real.length) return null;
  return real.reduce((a, b) => (a < b ? a : b));
}
