import type { ReactNode } from 'react';
import { useSession } from '../lib/session';
import { PageHeader, Notice } from './kit';

/** Wrap a page element: shows a polite "no access" message instead of the page when the user lacks the permission.
 *  (The server enforces permissions on every request regardless — this only keeps the screen tidy.) */
export function Guard({ perm, children }: { perm: string | string[]; children: ReactNode }) {
  const { can } = useSession();
  const need = Array.isArray(perm) ? perm : [perm];
  if (!need.some((p) => can(p))) {
    return (
      <div className="page">
        <PageHeader title="No access" />
        <Notice tone="warn">Your role does not include access to this page. If you need it, ask an administrator.</Notice>
      </div>
    );
  }
  return <>{children}</>;
}
