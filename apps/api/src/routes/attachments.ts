import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Db } from '@interior-books/db';
import type { Config } from '../config';
import { bad, conflict, forbidden, inCompany, notFound, parse } from '../context';
import type { Routes } from '../http';
import type { Perm } from '../perms';
import { audit } from '../ledger';
import { uuid } from '../schemas';

export const MAX_UPLOAD = 5 * 1024 * 1024;
/** Quotas: one person with upload rights cannot fill the server's disk (which would stop both companies). */
export const MAX_FILES_PER_RECORD = 20;
export const MAX_BYTES_PER_COMPANY = 2 * 1024 * 1024 * 1024;

/** Identify a file by its CONTENT, never by the name or type the browser claims. Only these are accepted. */
export function sniff(b: Buffer): { type: string; ext: string } | null {
  if (b.length > 4 && b.subarray(0, 5).toString('latin1') === '%PDF-') return { type: 'application/pdf', ext: 'pdf' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'image/png', ext: 'png' };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  return null;
}

const ENTITY: Record<string, { table: string; write: Perm; read: Perm }> = {
  purchase_doc: { table: 'purchase_docs', write: 'purchases.create', read: 'purchases.read' },
  sales_doc: { table: 'sales_docs', write: 'sales.create', read: 'sales.read' },
  vehicle: { table: 'vehicles', write: 'vehicles.write', read: 'vehicles.read' },
  employee: { table: 'employees', write: 'employees.write', read: 'payroll.access' },
  settlement: { table: 'settlements', write: 'settle.create', read: 'sales.read' },
};

const safeName = (n: string) => n.replace(/[\u0000-\u001f\u007f"\\/:*?<>|]+/g, '_').replace(/^\.+/, '').slice(0, 150) || 'file';

export function attachmentRoutes(r: Routes, db: Db, cfg: Config) {
  const dir = (companyId: string) => {
    const d = join(cfg.dataDir, 'uploads', companyId);
    mkdirSync(d, { recursive: true });
    return d;
  };

  r.rawPost('/api/attachments', 'attachments.write', async (a, req) => {
    const q = parse(z.object({ entityType: z.enum(['purchase_doc', 'sales_doc', 'vehicle', 'employee', 'settlement']), entityId: uuid }), req.query);
    const spec = ENTITY[q.entityType];
    if (!a.perms.has(spec.write)) throw forbidden(`Missing permission: ${spec.write}`);
    const file = await (req as any).file();
    if (!file) throw bad('Attach a file');
    const buf: Buffer = await file.toBuffer();
    if (file.file.truncated || buf.length > MAX_UPLOAD) throw Object.assign(new Error('File too large (max 5 MB)'), { statusCode: 413 });
    if (buf.length === 0) throw bad('The file is empty');
    const kind = sniff(buf);
    if (!kind) throw bad('Only PDF, PNG and JPEG files are accepted');
    return inCompany(db, a, async (c) => {
      const exists = (await c.q(`select 1 as x from ${spec.table} where id = $1`, [q.entityId]))[0];
      if (!exists) throw notFound('Record not found');
      const perRecord = (await c.q('select count(*)::int as n from attachments where entity_type = $1 and entity_id = $2', [q.entityType, q.entityId]))[0].n as number;
      if (perRecord >= MAX_FILES_PER_RECORD) throw conflict(`A record can hold at most ${MAX_FILES_PER_RECORD} files. Combine pages into one PDF.`);
      const used = Number((await c.q('select coalesce(sum(size_bytes),0) as b from attachments'))[0].b);
      if (used + buf.length > MAX_BYTES_PER_COMPANY) throw Object.assign(new Error('This company has used all of its document storage. Ask your administrator.'), { statusCode: 413 });
      const storageName = `${randomUUID()}.${kind.ext}`; // our own name: nothing from the upload decides where it is stored
      writeFileSync(join(dir(c.companyId), storageName), buf, { flag: 'wx' });
      const row = (
        await c.q(
          `insert into attachments (company_id, entity_type, entity_id, filename, content_type, size_bytes, sha256, storage_name, uploaded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [c.companyId, q.entityType, q.entityId, safeName(file.filename ?? 'file'), kind.type, buf.length, createHash('sha256').update(buf).digest('hex'), storageName, c.userId],
        )
      )[0];
      await audit(c, 'attach', q.entityType, q.entityId, null, { attachmentId: row.id, bytes: buf.length });
      return { id: row.id, filename: safeName(file.filename ?? 'file'), contentType: kind.type, size: buf.length };
    });
  });

  r.rawGet('/api/attachments/:id', 'any', async (a, req, reply) => {
    const id = parse(uuid, (req.params as any).id);
    return inCompany(db, a, async (c) => {
      const att = (await c.q('select * from attachments where id = $1', [id]))[0];
      if (!att) throw notFound();
      const spec = ENTITY[att.entityType];
      if (!spec || !c.perms.has(spec.read)) throw forbidden('Not allowed');
      if (!/^[0-9a-f-]{36}\.(pdf|png|jpg)$/.test(att.storageName)) throw notFound(); // belt and braces against path tricks
      const data = readFileSync(join(cfg.dataDir, 'uploads', c.companyId, att.storageName));
      if (att.entityType === 'employee') await audit(c, 'download', 'employee', att.entityId, null, { attachmentId: id }); // HR documents: every download is recorded
      reply
        .header('Content-Type', att.contentType)
        .header('Content-Disposition', `attachment; filename="${att.filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(att.filename)}`)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Cache-Control', 'private, no-store');
      return reply.send(data);
    });
  });

  r.rawDel('/api/attachments/:id', 'attachments.write', async (a, req) => {
    const id = parse(uuid, (req.params as any).id);
    return inCompany(db, a, async (c) => {
      const att = (await c.q('select * from attachments where id = $1', [id]))[0];
      if (!att) throw notFound();
      const spec = ENTITY[att.entityType];
      if (!spec || !c.perms.has(spec.write)) throw forbidden('Not allowed');
      // supporting evidence of anything already posted is kept for the statutory 5 years
      const table = att.entityType === 'purchase_doc' ? 'purchase_docs' : att.entityType === 'sales_doc' ? 'sales_docs' : att.entityType === 'settlement' ? 'settlements' : null;
      if (table) {
        const st = (await c.q(`select status from ${table} where id = $1`, [att.entityId]))[0]?.status;
        if (st === 'posted' || st === 'void') throw conflict('Supporting documents of a posted record are kept as evidence');
      }
      await c.q('delete from attachments where id = $1', [id]).catch(() => { throw forbidden('Attachments cannot be deleted'); });
      try { unlinkSync(join(cfg.dataDir, 'uploads', c.companyId, att.storageName)); } catch { /* already gone */ }
      await audit(c, 'detach', att.entityType, att.entityId, { filename: att.filename });
      return { ok: true };
    });
  });
}
