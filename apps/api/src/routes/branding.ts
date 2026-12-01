import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '@interior-books/db';
import { bad, inCompany, notFound, parse } from '../context';
import type { Routes } from '../http';
import { audit } from '../ledger';
import { sniff } from './attachments';

/** Logo, company stamp and signature printed on sales documents. PNG or JPEG only, small, and checked by content. */
export const MAX_IMAGE_BYTES = 512 * 1024;
const MAX_PIXELS_SIDE = 4000;
const KINDS = ['logo', 'stamp', 'signature'] as const;

/** Width and height read from the file itself, so a tiny file that expands to a huge picture is refused. */
export function imageSize(b: Buffer, type: string): { w: number; h: number } | null {
  if (type === 'image/png') return b.length >= 24 ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null;
  // JPEG: walk the segments until a start-of-frame marker
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

export function brandingRoutes(r: Routes, db: Db) {
  r.get('/api/company/images', 'any', async (c) =>
    c.q('select kind, content_type, size_bytes, sha256, updated_at from company_images order by kind'),
  );

  r.rawGet('/api/company/images/:kind', 'any', async (a, req, reply) => {
    const kind = parse(z.enum(KINDS), (req.params as any).kind);
    return inCompany(db, a, async (c) => {
      const img = (await c.q('select content_type, data, sha256 from company_images where kind = $1', [kind]))[0];
      if (!img) throw notFound('No image');
      reply
        .header('Content-Type', img.contentType)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('ETag', `"${img.sha256}"`)
        .header('Cache-Control', 'private, no-cache');
      return reply.send(Buffer.from(img.data));
    });
  });

  r.rawPost('/api/company/images/:kind', 'company.edit', async (a, req) => {
    const kind = parse(z.enum(KINDS), (req.params as any).kind);
    const file = await (req as any).file();
    if (!file) throw bad('Choose an image file');
    const buf: Buffer = await file.toBuffer();
    if (buf.length === 0) throw bad('The file is empty');
    if (file.file.truncated || buf.length > MAX_IMAGE_BYTES) throw Object.assign(new Error('The image is larger than 500 KB. Save a smaller copy (the logo does not need more than about 600 pixels wide)'), { statusCode: 413 });
    const type = sniff(buf);
    if (!type || type.type === 'application/pdf') throw bad('Only PNG and JPEG images are accepted');
    const size = imageSize(buf, type.type);
    if (!size || size.w < 1 || size.h < 1) throw bad('That image file could not be read');
    if (size.w > MAX_PIXELS_SIDE || size.h > MAX_PIXELS_SIDE) throw bad(`The image is ${size.w}×${size.h} pixels; keep each side under ${MAX_PIXELS_SIDE}`);
    return inCompany(db, a, async (c) => {
      const sha = createHash('sha256').update(buf).digest('hex');
      await c.q(
        `insert into company_images (company_id, kind, content_type, data, size_bytes, sha256, updated_by) values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (company_id, kind) do update set content_type = excluded.content_type, data = excluded.data, size_bytes = excluded.size_bytes, sha256 = excluded.sha256, updated_by = excluded.updated_by, updated_at = now()`,
        [c.companyId, kind, type.type, buf, buf.length, sha, c.userId],
      );
      await audit(c, 'update', 'company_image', kind, null, { bytes: buf.length, sha256: sha, width: size.w, height: size.h });
      return { kind, contentType: type.type, size: buf.length, width: size.w, height: size.h };
    });
  });

  r.rawDel('/api/company/images/:kind', 'company.edit', async (a, req) => {
    const kind = parse(z.enum(KINDS), (req.params as any).kind);
    return inCompany(db, a, async (c) => {
      await c.q('delete from company_images where kind = $1', [kind]);
      await audit(c, 'delete', 'company_image', kind);
      return { ok: true };
    });
  });
}
