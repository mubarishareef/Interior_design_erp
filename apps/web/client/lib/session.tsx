import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';

export interface MeCompany { id: string; name: string; trn: string | null; role: string }
export interface Me {
  user: { id: string; email: string; displayName: string | null };
  companies: MeCompany[];
  companyId: string | null;
  role: string | null;
  perms: string[];
  twoFactor: { enabled: boolean; recoveryCodesLeft: number; setupRequired: boolean };
}
/** What the password step answers: either signed in, or "now enter the code" with a short-lived ticket. */
export type LoginStep = { needs2fa: false } | { needs2fa: true; challenge: string };
interface SessionCtx {
  status: 'loading' | 'anon' | 'ready';
  me: Me | null;
  company: MeCompany | null;
  can: (perm: string) => boolean;
  login: (email: string, password: string) => Promise<LoginStep>;
  loginSecond: (challenge: string, proof: { code: string } | { recoveryCode: string }) => Promise<void>;
  logout: () => Promise<void>;
  switchCompany: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
}
const Ctx = createContext<SessionCtx>(null as unknown as SessionCtx);
export const useSession = () => useContext(Ctx);

/** Each company gets its own accent colour so you always know which set of books is open. */
const accentFor = (id: string) => ([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 2 === 0 ? 'a' : 'b');

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [status, setStatus] = useState<SessionCtx['status']>('loading');

  const refresh = useCallback(async () => {
    try { setMe(await api.get<Me>('/api/auth/me')); setStatus('ready'); } catch { setMe(null); setStatus('anon'); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const h = () => { setMe(null); setStatus('anon'); };
    window.addEventListener('ib:unauthorized', h);
    return () => window.removeEventListener('ib:unauthorized', h);
  }, []);

  const company = useMemo(() => me?.companies.find((c) => c.id === me.companyId) ?? null, [me]);
  useEffect(() => { document.documentElement.dataset.company = company ? accentFor(company.id) : 'a'; }, [company]);

  const value: SessionCtx = {
    status, me, company,
    can: (p) => !!me?.perms.includes(p),
    login: async (email, password) => {
      const r = await api.post<{ needs2fa?: boolean; challenge?: string }>('/api/auth/login', { email, password });
      if (r?.needs2fa && r.challenge) return { needs2fa: true, challenge: r.challenge };
      await refresh();
      return { needs2fa: false };
    },
    loginSecond: async (challenge, proof) => { await api.post('/api/auth/login/2fa', { challenge, ...proof }); await refresh(); },
    logout: async () => { try { await api.post('/api/auth/logout'); } finally { setMe(null); setStatus('anon'); } },
    switchCompany: async (id) => { await api.post('/api/auth/company', { companyId: id }); await refresh(); },
    refresh,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
