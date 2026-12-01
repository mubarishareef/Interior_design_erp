import { useRoutes, type RouteObject } from 'react-router-dom';
import { Shell } from './Shell';
import { LookupsProvider } from './lib/lookups';
import { useSession } from './lib/session';
import { Dashboard } from './pages/Dashboard';
import { ChooseCompany, ForcedTwoFactor, Login } from './pages/Login';
import { routes as accounting } from './pages/accounting';
import { routes as fleet } from './pages/fleet';
import { routes as people } from './pages/people';
import { routes as petty } from './pages/petty';
import { routes as purchases } from './pages/purchases';
import { routes as reports } from './pages/reports';
import { routes as sales } from './pages/sales';
import { routes as vat } from './pages/vat';
import { routes as settings } from './pages/settings';
import { Empty, LinkButton, Spinner } from './ui/kit';

function NotFound() {
  return <div className="page"><Empty title="Page not found" action={<LinkButton to="/">Back to the dashboard</LinkButton>}>That address does not exist.</Empty></div>;
}

function AppRoutes() {
  const children: RouteObject[] = [{ index: true, element: <Dashboard /> }, ...sales, ...purchases, ...petty, ...accounting, ...people, ...fleet, ...reports, ...settings, ...vat, { path: '*', element: <NotFound /> }];
  return useRoutes([{ element: <Shell />, children }]);
}

export function App() {
  const { status, me } = useSession();
  if (status === 'loading') return <Spinner />;
  if (status === 'anon') return <Login />;
  if (me?.twoFactor?.setupRequired) return <ForcedTwoFactor />;
  if (!me?.companyId) return <ChooseCompany />;
  return (
    <LookupsProvider>
      <AppRoutes />
    </LookupsProvider>
  );
}
