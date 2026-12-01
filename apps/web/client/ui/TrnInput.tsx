import { Input } from './kit';

/**
 * The tax registration number (TRN) box. A TRN is exactly 15 digits, so this box:
 *  - accepts digits only (letters, spaces and dashes typed or pasted are dropped, so "100-2345 6789..." pastes cleanly);
 *  - STOPS at 15: typing or pasting more does nothing;
 *  - shows a live count under the box, in red until it reaches exactly 15.
 * An empty box is fine (not every customer or supplier is VAT-registered). Callers still block Save while the count is 1 to 14.
 */
export const cleanDigits = (v: string) => v.replace(/\D/g, '').slice(0, 15);

export function TrnInput({ value, onChange, className = '', placeholder = '15 digits' }: { value: string | null | undefined; onChange: (v: string) => void; className?: string; placeholder?: string }) {
  const digits = cleanDigits(value ?? '');
  const n = digits.length;
  return (
    <>
      <Input className={className} value={digits} inputMode="numeric" autoComplete="off" maxLength={15} placeholder={placeholder} onChange={(e) => onChange(cleanDigits(e.target.value))} />
      {n > 0 && (
        <div className="small" style={{ marginTop: 4, color: n === 15 ? 'var(--muted, #6b665c)' : '#a33a2b' }} aria-live="polite">
          {n === 15 ? '15 of 15 digits ✓' : `${n} of 15 digits: a TRN needs exactly 15`}
        </div>
      )}
    </>
  );
}
