import { PostingError } from './posting';

/**
 * Document number formats. A pattern is literal text plus tokens:
 *   {seq}      the running number (padded with zeros to `seqPad` digits)
 *   {yyyy}     four-digit year of the document date      {yy}  two-digit year      {mm}  two-digit month
 *   {project}  the project code of the document
 * Literal text may only use letters, digits and  / - _ .  so a number is safe to print, search and put in a file name.
 * A pattern must contain {seq}. If the running number restarts every year it must also show the year, otherwise the
 * second January would reuse 0001 and collide with the first.
 */
export interface NumberFormat { pattern: string; seqPad: number; resetYearly: boolean }
export interface NumberInput { seq: number; date: string; projectCode?: string | null }

const TOKEN = /\{(seq|yyyy|yy|mm|project)\}/g;
const LITERAL = /^[A-Za-z0-9/\-_.]*$/;
export const MAX_NUMBER_LENGTH = 40;

export function validateNumberFormat(f: NumberFormat): void {
  const p = f.pattern;
  if (!p || p.length < 3 || p.length > 60) throw new PostingError('The number format must be 3 to 60 characters');
  if (!Number.isInteger(f.seqPad) || f.seqPad < 0 || f.seqPad > 8) throw new PostingError('Zero padding must be between 0 and 8 digits');
  const literal = p.replace(TOKEN, '');
  if (literal.includes('{') || literal.includes('}')) throw new PostingError('Unknown {token}. Use {seq}, {yyyy}, {yy}, {mm} or {project}');
  if (!LITERAL.test(literal)) throw new PostingError('Fixed text can only contain letters, digits and / - _ .');
  const count = (t: string) => (p.match(new RegExp(`\\{${t}\\}`, 'g')) ?? []).length;
  if (count('seq') !== 1) throw new PostingError('The number format needs exactly one {seq} (the running number)');
  if (f.resetYearly && count('yyyy') + count('yy') === 0) {
    throw new PostingError('A number that restarts every year must show the year ({yyyy} or {yy}), or next year would repeat old numbers. Choose "never restarts" instead if you want one continuous count');
  }
}

export function usesProject(f: NumberFormat): boolean {
  return f.pattern.includes('{project}');
}

/** The year the counter is kept under: the document's year, or 0 for a count that never restarts. */
export function sequenceYear(f: NumberFormat, date: string): number {
  return f.resetYearly ? Number(date.slice(0, 4)) : 0;
}

export function formatDocNumber(f: NumberFormat, i: NumberInput): string {
  validateNumberFormat(f);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.date)) throw new PostingError('The document date is not valid');
  if (!Number.isSafeInteger(i.seq) || i.seq < 1) throw new PostingError('The running number must be 1 or more');
  if (usesProject(f)) {
    if (!i.projectCode) throw new PostingError('This number format includes the project: choose a project on the document first');
    if (!LITERAL.test(i.projectCode)) throw new PostingError('The project code can only contain letters, digits and / - _ . to be used in a document number');
  }
  const out = f.pattern.replace(TOKEN, (_, t: string) => {
    switch (t) {
      case 'seq': return String(i.seq).padStart(f.seqPad, '0');
      case 'yyyy': return i.date.slice(0, 4);
      case 'yy': return i.date.slice(2, 4);
      case 'mm': return i.date.slice(5, 7);
      default: return i.projectCode!;
    }
  });
  if (out.length > MAX_NUMBER_LENGTH) throw new PostingError(`The resulting number is longer than ${MAX_NUMBER_LENGTH} characters`);
  return out;
}
