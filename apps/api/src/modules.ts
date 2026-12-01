import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import type { Db } from '@interior-books/db';
import type { Config } from './config';
import type { Routes } from './http';
import { attachmentRoutes, MAX_UPLOAD } from './routes/attachments';
import { brandingRoutes } from './routes/branding';
import { companyRoutes } from './routes/company';
import { hrRoutes } from './routes/hr';
import { groupRoutes } from './routes/group';
import { importRoutes } from './routes/imports';
import { journalRoutes } from './routes/journals';
import { memberRoutes } from './routes/members';
import { numberingRoutes } from './routes/numbering';
import { partyRoutes } from './routes/parties';
import { pettyRoutes } from './routes/petty';
import { purchaseRoutes } from './routes/purchases';
import { reportRoutes } from './routes/reports';
import { salesRoutes } from './routes/sales';
import { settlementRoutes } from './routes/settlements';
import { vatRoutes } from './routes/vat';
import { vehicleRoutes } from './routes/vehicles';
import { workbookRoutes } from './routes/workbook';

/** Every feature module registers its routes here. */
export async function registerModules(app: FastifyInstance, r: Routes, db: Db, cfg: Config) {
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD, files: 1, fields: 5, parts: 8 } });
  companyRoutes(r, db);
  brandingRoutes(r, db);
  numberingRoutes(r);
  memberRoutes(r, db);
  partyRoutes(r);
  salesRoutes(r);
  const purchases = purchaseRoutes(r);
  settlementRoutes(r);
  pettyRoutes(r);
  journalRoutes(r);
  reportRoutes(r);
  groupRoutes(r, db);
  vatRoutes(r);
  hrRoutes(r, cfg);
  vehicleRoutes(r, purchases);
  attachmentRoutes(r, db, cfg);
  importRoutes(r, db);
  workbookRoutes(r, db, cfg, purchases);
}
