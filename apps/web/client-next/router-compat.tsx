'use client';
// NEW FILE (migration): the subset of `react-router-dom` (v7) that the original screens use, implemented on Next.js App Router
// navigation. next.config.ts aliases 'react-router-dom' to this module (and tsconfig maps it for type checking), so the original
// page files in client/ are used byte-for-byte. Covered API (inventoried from the original source):
//   Link (to, className, onClick, children) · NavLink (to, end, className fn) · useNavigate (path | -1, {replace})
//   useParams · useSearchParams ([params, setter(next | (prev) => next, {replace})]) · useLocation (pathname/search/hash)
//   Outlet (renders the Next.js page passed down by the layout) · useRoutes (renders the layout element; Next does the routing)
//   types RouteObject · BrowserRouter (pass-through, kept for completeness)
// Behaviour notes: react-router never scrolls on navigation (the original Shell scrolls to top on path changes itself), so every
// navigation here uses { scroll: false }. No location state is used anywhere in the original UI.
import NextLink from 'next/link';
import { useParams as useNextParams, usePathname, useRouter, useSearchParams as useNextSearchParams } from 'next/navigation';
import { createContext, useCallback, useContext, useMemo, type MouseEventHandler, type ReactElement, type ReactNode } from 'react';

export interface RouteObject {
  path?: string;
  index?: boolean;
  element?: ReactNode;
  children?: RouteObject[];
}

type To = string;
interface NavigateOptions { replace?: boolean }

const OutletCtx = createContext<ReactNode>(null);

/** Provided by the root client layout with the current Next.js page. */
export function OutletProvider({ children, page }: { children: ReactNode; page: ReactNode }) {
  return <OutletCtx.Provider value={page}>{children}</OutletCtx.Provider>;
}

/** Where react-router rendered the matched child route, the current Next.js page is rendered. */
export function Outlet(): ReactElement {
  return <>{useContext(OutletCtx)}</>;
}

/**
 * The original App calls useRoutes([{ element: <Shell />, children }]). Next.js does the URL matching, so this renders the layout
 * element of the first route (the Shell); the Shell's <Outlet/> then renders the Next.js page.
 */
export function useRoutes(routes: RouteObject[]): ReactElement | null {
  const el = routes[0]?.element;
  return el ? <>{el}</> : null;
}

export function BrowserRouter({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function useNavigate() {
  const router = useRouter();
  return useCallback((to: To | number, opts: NavigateOptions = {}) => {
    if (typeof to === 'number') {
      if (to === -1) router.back();
      else window.history.go(to);
      return;
    }
    if (opts.replace) router.replace(to, { scroll: false });
    else router.push(to, { scroll: false });
  }, [router]);
}

export function useParams<T extends Record<string, string | undefined> = Record<string, string | undefined>>(): T {
  const p = useNextParams() ?? {};
  // react-router gives strings; App Router gives string | string[] (only catch-all segments are arrays; none are used here)
  return Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? v.join('/') : v])) as T;
}

export function useLocation() {
  const pathname = usePathname() ?? '/';
  const sp = useNextSearchParams();
  const search = sp && sp.toString() ? `?${sp.toString()}` : '';
  return useMemo(() => ({ pathname, search, hash: typeof window === 'undefined' ? '' : window.location.hash, state: null, key: 'default' }), [pathname, search]);
}

type ParamsInit = URLSearchParams | string | Record<string, string | string[]> | [string, string][];
const toParams = (init: ParamsInit): URLSearchParams => {
  if (init instanceof URLSearchParams) return new URLSearchParams(init);
  if (typeof init === 'string' || Array.isArray(init)) return new URLSearchParams(init as string);
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(init)) for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
  return p;
};

export function useSearchParams(): [URLSearchParams, (next: ParamsInit | ((prev: URLSearchParams) => ParamsInit), opts?: NavigateOptions) => void] {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const ro = useNextSearchParams();
  const current = useMemo(() => new URLSearchParams(ro?.toString() ?? ''), [ro]);
  const set = useCallback((next: ParamsInit | ((prev: URLSearchParams) => ParamsInit), opts: NavigateOptions = {}) => {
    // like react-router, the updater receives the params as they are NOW (read from the address bar, not a stale render)
    const prev = new URLSearchParams(typeof window === 'undefined' ? current.toString() : window.location.search);
    const p = toParams(typeof next === 'function' ? next(prev) : next);
    const qs = p.toString();
    const url = qs ? `${pathname}?${qs}` : pathname;
    if (opts.replace) router.replace(url, { scroll: false });
    else router.push(url, { scroll: false });
  }, [router, pathname, current]);
  return [current, set];
}

interface LinkProps { to: To; className?: string; onClick?: MouseEventHandler<HTMLAnchorElement>; children?: ReactNode; title?: string; replace?: boolean }

export function Link({ to, className, onClick, children, title, replace }: LinkProps) {
  return <NextLink href={to} className={className} onClick={onClick} title={title} replace={replace} scroll={false} prefetch={false}>{children}</NextLink>;
}

interface NavLinkProps { to: To; end?: boolean; className?: string | ((s: { isActive: boolean; isPending: boolean }) => string); children?: ReactNode; title?: string }

/** Active rule of react-router v7: exact match with `end`, otherwise the path or any path below it (segment boundary). */
export function NavLink({ to, end, className, children, title }: NavLinkProps) {
  const pathname = usePathname() ?? '/';
  const target = to.split('?')[0].replace(/\/+$/, '') || '/';
  const here = pathname.replace(/\/+$/, '') || '/';
  const isActive = end || target === '/' ? here === target : here === target || here.startsWith(`${target}/`);
  const cls = typeof className === 'function' ? className({ isActive, isPending: false }) : [className, isActive ? 'active' : ''].filter(Boolean).join(' ');
  return <NextLink href={to} className={cls} aria-current={isActive ? 'page' : undefined} title={title} scroll={false} prefetch={false}>{children}</NextLink>;
}
