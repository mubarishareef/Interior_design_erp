import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { useSession } from './session';

export interface Account { id: string; code: string; name: string; type: 'Asset' | 'Liability' | 'Equity' | 'Revenue' | 'Expense'; isPostable: boolean; isBank: boolean }
export interface TaxCode { id: string; code: string; name: string; treatment: string; rateBp: number; vatBox: string | null; vatBoxPurchase: string | null }
export interface Party { id: string; kind: 'customer' | 'supplier' | 'both'; code: string; name: string; trn: string | null; email: string | null; phone: string | null; address: string | null; paymentTermsDays: number; isActive: boolean }
export interface Project { id: string; code: string; name: string; clientId: string | null; clientName: string | null; contractValue: number; status: string }
export interface Vehicle { id: string; code: string; plate: string; make: string | null; model: string | null; status: string }

interface L {
  ready: boolean;
  accounts: Account[];
  taxCodes: TaxCode[];
  parties: Party[];
  projects: Project[];
  vehicles: Vehicle[];
  /** Re-fetch one list after you create or change something. */
  reload: (what?: 'accounts' | 'taxCodes' | 'parties' | 'projects' | 'vehicles' | 'all') => Promise<void>;
}
const Ctx = createContext<L>(null as unknown as L);
export const useLookups = () => useContext(Ctx);

const SALES_TREATMENTS = ['standard', 'zero', 'exempt', 'oos', 'disbursement'];
export const salesTaxCodes = (all: TaxCode[]) => all.filter((t) => SALES_TREATMENTS.includes(t.treatment));
export const isVatable = (t: { treatment: string }) => ['standard', 'reverse-charge', 'blocked'].includes(t.treatment);
export const customers = (p: Party[]) => p.filter((x) => x.kind !== 'supplier');
export const suppliers = (p: Party[]) => p.filter((x) => x.kind !== 'customer');

export function LookupsProvider({ children }: { children: ReactNode }) {
  const { me, can } = useSession();
  const companyId = me?.companyId ?? null;
  const [s, setS] = useState({ ready: false, accounts: [] as Account[], taxCodes: [] as TaxCode[], parties: [] as Party[], projects: [] as Project[], vehicles: [] as Vehicle[] });

  const load = useCallback(async (what: string = 'all') => {
    if (!companyId) return;
    const want = (k: string) => what === 'all' || what === k;
    const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
    const [accounts, taxCodes, parties, projects, vehicles] = await Promise.all([
      want('accounts') ? safe(api.get<Account[]>('/api/accounts'), null) : null,
      want('taxCodes') ? safe(api.get<TaxCode[]>('/api/tax-codes'), null) : null,
      want('parties') ? safe(api.get<Party[]>('/api/parties'), null) : null,
      want('projects') ? safe(api.get<Project[]>('/api/projects'), null) : null,
      want('vehicles') && can('vehicles.read') ? safe(api.get<Vehicle[]>('/api/vehicles'), null) : null,
    ]);
    setS((prev) => ({ ready: true, accounts: accounts ?? prev.accounts, taxCodes: taxCodes ?? prev.taxCodes, parties: parties ?? prev.parties, projects: projects ?? prev.projects, vehicles: vehicles ?? prev.vehicles }));
  }, [companyId, can]);

  useEffect(() => {
    setS({ ready: false, accounts: [], taxCodes: [], parties: [], projects: [], vehicles: [] });
    void load('all');
  }, [companyId]); // eslint-disable-line react-hooks/exhaustive-deps

  return <Ctx.Provider value={{ ...s, reload: (w) => load(w ?? 'all') }}>{children}</Ctx.Provider>;
}
