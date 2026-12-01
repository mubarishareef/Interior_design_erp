import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { NAV } from './nav';
import { useSession } from './lib/session';
import { Icon } from './ui/kit';
import { HelpTips } from './ui/HelpTips';

export function Shell() {
  const { me, company, can, switchCompany, logout } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const loc = useLocation();
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => { window.scrollTo(0, 0); setNavOpen(false); }, [loc.pathname]);

  const initials = (me?.user.displayName ?? me?.user.email ?? '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join('');
  return (
    <div className="shell">
      <div className={`scrim ${navOpen ? 'on' : ''}`} onClick={() => setNavOpen(false)} />
      <aside className={`sidebar ${navOpen ? 'open' : ''}`}>
        <div className="brand"><div className="brand-mark">B</div><div className="brand-name">Interior Books</div></div>

        <div className="company-switch" ref={ref}>
          <button className="company-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
            <div className="grow">
              <div className="company-name">{company?.name}</div>
              <div className="company-sub">{company?.trn ? `TRN ${company.trn}` : 'No TRN set'} · {me?.role}</div>
            </div>
            {(me?.companies.length ?? 0) > 1 && <Icon name="down" size={16} />}
          </button>
          {open && (me?.companies.length ?? 0) > 1 && (
            <div className="menu" role="menu">
              {me!.companies.map((c) => (
                <button key={c.id} role="menuitem" onClick={async () => { setOpen(false); if (c.id !== company?.id) await switchCompany(c.id); }}>
                  <div className="row"><span className="grow">{c.name}</span>{c.id === company?.id && <Icon name="check" size={16} />}</div>
                  <div className="small muted">{c.role}</div>
                </button>
              ))}
            </div>
          )}
        </div>

        <nav>
          {NAV.map((g) => {
            const items = g.items.filter((i) => !i.perm || can(i.perm));
            if (!items.length) return null;
            return (
              <div className="nav-group" key={g.label}>
                <div className="nav-label">{g.label}</div>
                {items.map((i) => (
                  <NavLink key={i.to} to={i.to} end={i.end ?? false} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                    <Icon name={i.icon} />{i.label}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="user-chip">
            <div className="avatar">{initials}</div>
            <div className="grow"><div className="ink" style={{ color: 'var(--ink)', fontWeight: 500 }}>{me?.user.displayName ?? me?.user.email}</div><div className="small muted">{me?.user.email}</div></div>
            <button className="btn ghost icon-only" onClick={() => void logout()} title="Sign out" aria-label="Sign out"><Icon name="logout" /></button>
          </div>
        </div>
      </aside>
      <main className="main">
        <div className="mobile-bar no-print">
          <button className="btn ghost icon-only" onClick={() => setNavOpen(true)} aria-label="Open menu"><Icon name="menu" /></button>
          <div className="brand-mark">B</div>
          <div className="grow"><div className="company-name">{company?.name}</div></div>
        </div>
        <Outlet key={company?.id} />
        <HelpTips />
      </main>
    </div>
  );
}
