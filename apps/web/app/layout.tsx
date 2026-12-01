import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
// Stylesheets in the ORIGINAL order: main.tsx imported App (whose route files import the area CSS) before styles.css,
// so the area stylesheets come first and the global design system last (later rules win on equal specificity).
import '../client/pages/accounting/area.css';
import '../client/pages/purchases/area.css';
import '../client/pages/reports/area.css';
import '../client/styles.css';
import { ClientRoot } from '../client-next/ClientRoot';

// Same title and icon as the original index.html (inline SVG favicon: black rounded square, cream "B").
const FAVICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23111'/%3E%3Cpath d='M9 22V10h6.2c2.4 0 3.8 1.2 3.8 3.1 0 1.3-.7 2.3-1.9 2.7 1.5.3 2.4 1.4 2.4 2.9 0 2.1-1.6 3.3-4.2 3.3H9Zm2.4-7.2h3.5c1.1 0 1.8-.5 1.8-1.5s-.7-1.4-1.8-1.4h-3.5v2.9Zm0 5.2h3.8c1.2 0 1.9-.5 1.9-1.6s-.7-1.6-1.9-1.6h-3.8V20Z' fill='%23F7F6F3'/%3E%3C/svg%3E";

export const metadata: Metadata = {
  title: 'Interior Books',
  icons: { icon: FAVICON },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, colorScheme: 'light' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* the original index.html had <div id="root">; kept so #root CSS (height: 100%) applies */}
        <div id="root">
          <ClientRoot>{children}</ClientRoot>
        </div>
      </body>
    </html>
  );
}
