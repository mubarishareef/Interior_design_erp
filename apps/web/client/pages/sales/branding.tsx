import { useState } from 'react';
import { useQuery } from '../../lib/api';

export type BrandKind = 'logo' | 'stamp' | 'signature';

/**
 * How this company wants its sales documents to look: the layout, the default "Payment mode" line, and which pictures
 * (logo, stamp, signature) it has uploaded. Read from /api/company (open to every member), not from the document.
 */
export function useInvoiceBranding() {
  const co = useQuery<any>('/api/company');
  const imgs = useQuery<{ kind: string; sha256: string }[]>('/api/company/images');
  const have = new Map((imgs.data ?? []).map((i) => [i.kind, i.sha256]));
  return {
    ready: !co.loading && !imgs.loading,
    style: (co.data?.invoiceStyle === 'simple' ? 'simple' : 'detailed') as 'simple' | 'detailed',
    paymentMode: (co.data?.paymentMode ?? '') as string,
    has: (k: BrandKind) => have.has(k),
    /** The picture's address; the content hash makes the browser reload it after it is replaced. */
    url: (k: BrandKind) => `/api/company/images/${k}?v=${(have.get(k) ?? '').slice(0, 12)}`,
  };
}

/** A company picture that simply disappears if it cannot be loaded (so a missing image never leaves a broken-image icon on an invoice). */
export function BrandImg({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return <img src={src} alt={alt} className={className} onError={() => setBroken(true)} />;
}

/** dd/mm/yyyy, the way the paper invoices write dates. */
export const dmy = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
