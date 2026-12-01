import { Fragment, useState } from 'react';
import { qs, useQuery } from '../../lib/api';
import { titleCase } from '../../lib/fmt';
import { Badge, Card, Empty, Icon, Loading, Select } from '../../ui/kit';

const ENTITIES = ['sales_doc', 'purchase_doc', 'settlement', 'journal', 'party', 'project', 'account', 'tax_code', 'account_role', 'period', 'company', 'member', 'employee', 'payroll_run', 'vehicle', 'depreciation', 'parties', 'accounts', 'opening_balances'];
const stamp = (s: string) => new Date(s).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export function Audit() {
  const [entity, setEntity] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery<any[]>(`/api/audit${qs({ limit: 200, entity })}`);
  const rows = q.data ?? [];
  const tone = (a: string) => (['void', 'delete', 'remove', 'reopen', 'view_sensitive'].includes(a) ? 'red' : ['post', 'pay', 'create', 'import'].includes(a) ? 'green' : 'neutral');

  return (
    <Card flush>
      <div className="toolbar">
        <Select value={entity} onChange={(e) => setEntity(e.target.value)} style={{ maxWidth: 240 }} aria-label="Filter by record type">
          <option value="">All record types</option>
          {ENTITIES.map((e) => <option key={e} value={e}>{titleCase(e)}</option>)}
        </Select>
        <span className="grow" />
        <span className="small muted">Latest {rows.length} entries · the log cannot be edited or deleted</span>
      </div>
      <Loading q={q}>
        {rows.length === 0 ? <Empty title="Nothing logged yet" /> : (
          <div className="table-wrap">
            <table className="t dense">
              <thead><tr><th style={{ width: 28 }} /><th>When</th><th>Who</th><th>Action</th><th>Record</th><th>Record id</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const has = r.before != null || r.after != null;
                  return (
                    <Fragment key={r.id}>
                      <tr className={has ? 'click' : ''} onClick={has ? () => setOpen(open === r.id ? null : r.id) : undefined}>
                        <td>{has && <Icon name={open === r.id ? 'down' : 'right'} size={14} />}</td>
                        <td className="nowrap">{stamp(r.at)}</td>
                        <td>{r.userEmail ?? <span className="faint">system</span>}</td>
                        <td><Badge tone={tone(r.action) as any}>{titleCase(r.action)}</Badge></td>
                        <td>{titleCase(r.entity)}</td>
                        <td className="mono small muted">{r.entityId ? String(r.entityId).slice(0, 8) : ''}</td>
                      </tr>
                      {open === r.id && (
                        <tr>
                          <td />
                          <td colSpan={5} style={{ background: 'var(--surface-2)' }}>
                            <div className="grid c2">
                              <div><div className="small muted mb-8">Before</div><pre className="mono small" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{r.before ? JSON.stringify(r.before, null, 2) : '—'}</pre></div>
                              <div><div className="small muted mb-8">After</div><pre className="mono small" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{r.after ? JSON.stringify(r.after, null, 2) : '—'}</pre></div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Loading>
    </Card>
  );
}
