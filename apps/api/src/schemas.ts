import { z } from 'zod';
import { uuidRe } from './http';

export const uuid = z.string().regex(uuidRe, 'must be an id');
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s, 'not a real date');
/** Money on the wire is whole fils. */
export const fils = z.number().int().min(0).max(100_000_000_000_000);
export const trn = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^[0-9]{15}$/, 'TRN must be 15 digits'));
export const text = (max = 500) => z.string().trim().max(max);
export const optText = (max = 500) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

export const docLine = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().positive().max(1e9),
  unitPrice: fils,
  accountId: uuid,
  taxCodeId: uuid,
  projectId: uuid.nullish(),
  vehicleId: uuid.nullish(),
});
export type DocLineIn = z.infer<typeof docLine>;

export const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
export const idem = z.string().trim().min(8).max(100).optional();
