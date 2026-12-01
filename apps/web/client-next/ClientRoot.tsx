'use client';
// NEW FILE (migration): the original src/main.tsx, adapted to the App Router. Same provider order as the original
// (BrowserRouter -> ToastProvider -> SessionProvider -> App); the current Next.js page is handed to the original Shell's <Outlet/>.
import type { ReactNode } from 'react';
import { App } from '../client/App';
import { SessionProvider } from '../client/lib/session';
import { ToastProvider } from '../client/ui/kit';
import { OutletProvider } from './router-compat';

export function ClientRoot({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <SessionProvider>
        <OutletProvider page={children}>
          <App />
        </OutletProvider>
      </SessionProvider>
    </ToastProvider>
  );
}
