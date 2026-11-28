import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import { audit } from './lib/audit.js';
import { assertFamily, requireDevice, requireUser, type TokenService } from './lib/auth.js';
import { badRequest, HttpError, notFound } from './lib/errors.js';
import { createCommand } from './services.js';

/**
 * Authorised file sharing: ONLY files the supervised user explicitly picks with the OS picker
 * (Android: Photo Picker / ACTION_OPEN_DOCUMENT) are uploaded — never bulk/silent gallery access.
 * At rest: per-file random AES-256-GCM key, wrapped by FILES_MASTER_KEY. In transit: TLS.
 * Blob layout on disk: iv(12) | ciphertext | tag(16).
 */
export const FILE_CATEGORIES = ['photo', 'video', 'document', 'audio', 'other'] as const;
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp|heic|heif|avif)|video\/(mp4|webm|3gpp|quicktime)|audio\/(mpeg|mp4|ogg|aac|wav|webm)|application\/pdf|text\/plain)$/;

export class FileVault {
  private master: Buffer;
  constructor(private cfg: Config) { this.master = Buffer.from(cfg.FILES_MASTER_KEY, 'base64'); }

  private wrap(key: Buffer): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.master, iv);
    const ct = Buffer.concat([c.update(key), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]);
  }
  private unwrap(blob: Buffer): Buffer {
    const d = createDecipheriv('aes-256-gcm', this.master, blob.subarray(0, 12));
    d.setAuthTag(blob.subarray(12, 28));
    return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
  }
  private file(key: string) { return path.resolve(this.cfg.FILES_DIR, key.slice(0, 2), key); }

  /** Streams `input` to disk encrypted; enforces the size limit while streaming. */
  async store(input: Readable): Promise<{ storageKey: string; keyWrapped: Buffer; size: number; sha256: Buffer }> {
    const storageKey = randomUUID().replace(/-/g, '');
    const target = this.file(storageKey);
    await mkdir(path.dirname(target), { recursive: true });
    const key = randomBytes(32), iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const hash = createHash('sha256');
    const max = this.cfg.FILES_MAX_MB * 1024 * 1024;
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _e, cb) {
        size += chunk.length;
        if (size > max) return cb(new HttpError(413, 'file_too_large'));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    const out = createWriteStream(target, { flags: 'wx', mode: 0o600 });
    out.write(iv);
    try {
      await pipeline(input, meter, cipher, out, { end: false });
      await new Promise<void>((res, rej) => out.end(cipher.getAuthTag(), (e?: Error | null) => (e ? rej(e) : res())));
    } catch (e) {
      out.destroy();
      await rm(target, { force: true });
      throw e;
    }
    return { storageKey, keyWrapped: this.wrap(key), size, sha256: hash.digest() };
  }

  /** Decrypting read stream. GCM tag is verified at the end of the stream (an error aborts the response). */
  async read(storageKey: string, keyWrapped: Buffer): Promise<Readable> {
    const p = this.file(storageKey);
    const { size } = await stat(p);
    const fh = await open(p, 'r');
    const iv = Buffer.alloc(12), tag = Buffer.alloc(16);
    await fh.read(iv, 0, 12, 0);
    await fh.read(tag, 0, 16, size - 16);
    await fh.close();
    const d = createDecipheriv('aes-256-gcm', this.unwrap(keyWrapped), iv);
    d.setAuthTag(tag);
    const src = createReadStream(p, { start: 12, end: size - 17 });
    return src.pipe(d);
  }

  async remove(storageKey: string) { await rm(this.file(storageKey), { force: true }); }
}

function safeName(n: string) { return n.replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').slice(0, 200) || 'arquivo'; }

export async function fileRoutes(app: FastifyInstance, { db, tokens, hub, vault, cfg }: { db: Db; tokens: TokenService; hub: Hub; vault: FileVault; cfg: Config }) {
  const uuid = z.string().uuid();
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  async function logAccess(fileId: string, familyId: string, actorType: 'user' | 'admin' | 'device', actorId: string, action: string, ip: string) {
    await db.query('INSERT INTO file_access_log (file_id, family_id, actor_type, actor_id, action, ip) VALUES ($1,$2,$3,$4,$5,$6)', [fileId, familyId, actorType, actorId, action, ip]);
  }

  // ---------- device: share a file picked by the user ----------
  app.post('/v1/device/files', { preHandler: requireDevice(db), bodyLimit: cfg.FILES_MAX_MB * 1024 * 1024 + 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, rep) => {
    const q = z.object({ name: z.string().min(1).max(255), mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/).max(100), category: z.enum(FILE_CATEGORIES), note: z.string().max(300).optional() }).parse(req.query);
    if (!req.headers['content-type']?.startsWith('application/octet-stream')) throw badRequest('expected_octet_stream');
    const d = req.device!;
    const stored = await vault.store(req.body as Readable);
    const r = await db.query(
      `INSERT INTO shared_files (family_id, device_id, child_id, name, mime, size_bytes, category, note, sha256, storage_key, key_wrapped)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, created_at AS "createdAt"`,
      [d.familyId, d.deviceId, d.childId, safeName(q.name), q.mime.toLowerCase(), stored.size, q.category, q.note ?? null, stored.sha256, stored.storageKey, stored.keyWrapped]);
    const id = r.rows[0].id as string;
    await logAccess(id, d.familyId, 'device', d.deviceId, 'upload', req.ip);
    hub.sendToFamily(d.familyId, { type: 'event', event: { kind: 'file_shared', fileId: id, deviceId: d.deviceId, name: safeName(q.name), category: q.category, size: stored.size } });
    rep.code(201);
    return { id, size: stored.size, sha256: stored.sha256.toString('hex') };
  });

  app.get('/v1/device/files', { preHandler: requireDevice(db) }, async (req) => {
    const r = await db.query(`SELECT id, name, mime, size_bytes::float8 AS size, category, created_at AS "createdAt" FROM shared_files WHERE device_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 200`, [req.device!.deviceId]);
    return { files: r.rows };
  });

  /** The supervised user can stop sharing at any time; content is deleted. */
  app.delete<{ Params: { id: string } }>('/v1/device/files/:id', { preHandler: requireDevice(db) }, async (req, rep) => {
    const id = uuid.parse(req.params.id);
    const r = await db.query(`UPDATE shared_files SET revoked_at = now(), revoked_by = 'device' WHERE id = $1 AND device_id = $2 AND revoked_at IS NULL RETURNING storage_key, family_id`, [id, req.device!.deviceId]);
    if (!r.rows[0]) throw notFound();
    await vault.remove(r.rows[0].storage_key);
    await logAccess(id, r.rows[0].family_id, 'device', req.device!.deviceId, 'revoke', req.ip);
    hub.sendToFamily(r.rows[0].family_id, { type: 'event', event: { kind: 'file_revoked', fileId: id } });
    rep.code(204);
  });

  // ---------- family panel ----------
  const user = requireUser(db, tokens);

  app.get<{ Params: { fid: string } }>('/v1/families/:fid/files', { preHandler: user }, async (req) => {
    const fid = uuid.parse(req.params.fid);
    assertFamily(req.user, fid, 'files');
    const q = z.object({ q: z.string().max(100).optional(), category: z.enum(FILE_CATEGORIES).optional(), deviceId: uuid.optional() }).parse(req.query);
    const r = await db.query(
      `SELECT f.id, f.name, f.mime, f.size_bytes::float8 AS size, f.category, f.note, f.created_at AS "createdAt", f.device_id AS "deviceId", d.name AS "deviceName", c.name AS "childName",
              encode(f.sha256, 'hex') AS sha256, (SELECT count(*) FROM file_access_log l WHERE l.file_id = f.id AND l.action = 'view')::int AS views
         FROM shared_files f LEFT JOIN devices d ON d.id = f.device_id JOIN child_profiles c ON c.id = f.child_id
        WHERE f.family_id = $1 AND f.revoked_at IS NULL
          AND ($2::text IS NULL OR f.name ILIKE '%' || $2 || '%' OR f.note ILIKE '%' || $2 || '%')
          AND ($3::text IS NULL OR f.category = $3) AND ($4::uuid IS NULL OR f.device_id = $4)
        ORDER BY f.created_at DESC LIMIT 500`, [fid, q.q ?? null, q.category ?? null, q.deviceId ?? null]);
    return { files: r.rows };
  });

  app.get<{ Params: { fid: string; id: string } }>('/v1/families/:fid/files/:id/content', { preHandler: user }, async (req, rep) => {
    const fid = uuid.parse(req.params.fid), id = uuid.parse(req.params.id);
    const { viaGrant } = assertFamily(req.user, fid, 'files');
    const r = await db.query('SELECT name, mime, storage_key, key_wrapped, size_bytes FROM shared_files WHERE id = $1 AND family_id = $2 AND revoked_at IS NULL', [id, fid]);
    const f = r.rows[0];
    if (!f) throw notFound();
    await logAccess(id, fid, viaGrant ? 'admin' : 'user', req.user!.userId, 'view', req.ip);
    if (viaGrant) await audit(db, { familyId: fid, actorType: 'user', actorId: req.user!.userId, viaGrant, action: 'file.view', target: id, ip: req.ip });
    const inline = INLINE_SAFE.test(f.mime);
    rep.header('Content-Type', inline ? f.mime : 'application/octet-stream')
      .header('Content-Length', String(f.size_bytes))
      .header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`)
      .header('Content-Security-Policy', "sandbox; default-src 'none'")
      .header('Cache-Control', 'private, no-store');
    return rep.send(await vault.read(f.storage_key, f.key_wrapped));
  });

  app.delete<{ Params: { fid: string; id: string } }>('/v1/families/:fid/files/:id', { preHandler: user }, async (req, rep) => {
    const fid = uuid.parse(req.params.fid), id = uuid.parse(req.params.id);
    const { viaGrant } = assertFamily(req.user, fid, 'files');
    const r = await db.query(`UPDATE shared_files SET revoked_at = now(), revoked_by = $3 WHERE id = $1 AND family_id = $2 AND revoked_at IS NULL RETURNING storage_key`, [id, fid, viaGrant ? 'admin' : 'guardian']);
    if (!r.rows[0]) throw notFound();
    await vault.remove(r.rows[0].storage_key);
    await logAccess(id, fid, viaGrant ? 'admin' : 'user', req.user!.userId, 'delete', req.ip);
    await audit(db, { familyId: fid, actorType: 'user', actorId: req.user!.userId, viaGrant, action: 'file.delete', target: id, ip: req.ip });
    rep.code(204);
  });

  app.get<{ Params: { fid: string; id: string } }>('/v1/families/:fid/files/:id/access-log', { preHandler: user }, async (req) => {
    const fid = uuid.parse(req.params.fid), id = uuid.parse(req.params.id);
    assertFamily(req.user, fid, 'files');
    const r = await db.query(
      `SELECT l.actor_type AS "actorType", coalesce(u.email, d.name) AS actor, l.action, l.created_at AS "createdAt"
         FROM file_access_log l LEFT JOIN users u ON u.id = l.actor_id LEFT JOIN devices d ON d.id = l.actor_id
        WHERE l.file_id = $1 AND l.family_id = $2 ORDER BY l.id DESC LIMIT 200`, [id, fid]);
    return { entries: r.rows };
  });

  /** Asks the supervised user to share something; they choose (or not) with the system picker. */
  app.post<{ Params: { fid: string; did: string } }>('/v1/families/:fid/devices/:did/file-requests', { preHandler: user }, async (req, rep) => {
    const fid = uuid.parse(req.params.fid), did = uuid.parse(req.params.did);
    const { viaGrant } = assertFamily(req.user, fid, 'files');
    const b = z.object({ message: z.string().min(1).max(300), category: z.enum(FILE_CATEGORIES).optional() }).parse(req.body);
    const d = await db.query('SELECT 1 FROM devices WHERE id = $1 AND family_id = $2 AND revoked_at IS NULL', [did, fid]);
    if (!d.rowCount) throw notFound();
    const cmd = await createCommand({ db, hub }, fid, did, 'file_request', b, req.user!.userId);
    await audit(db, { familyId: fid, actorType: 'user', actorId: req.user!.userId, viaGrant, action: 'file.request', target: did, ip: req.ip });
    rep.code(201);
    return cmd;
  });
}

// ---------- technical logs ----------
export async function logRoutes(app: FastifyInstance, { db, tokens }: { db: Db; tokens: TokenService }) {
  const uuid = z.string().uuid();
  app.post('/v1/device/logs', { preHandler: requireDevice(db), config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, rep) => {
    const b = z.object({ entries: z.array(z.object({ level: z.enum(['debug', 'info', 'warn', 'error']), tag: z.string().min(1).max(40), message: z.string().max(1000), time: z.string().datetime().optional() })).min(1).max(200) }).parse(req.body);
    const d = req.device!;
    const vals: unknown[] = [];
    const rows = b.entries.map((e, i) => { vals.push(d.deviceId, d.familyId, e.level, e.tag, e.message, e.time ?? null); const o = i * 6; return `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6})`; });
    await db.query(`INSERT INTO device_logs (device_id, family_id, level, tag, message, device_time) VALUES ${rows.join(',')}`, vals);
    rep.code(204);
  });

  app.get<{ Params: { fid: string; did: string } }>('/v1/families/:fid/devices/:did/logs', { preHandler: requireUser(db, tokens) }, async (req) => {
    const fid = uuid.parse(req.params.fid), did = uuid.parse(req.params.did);
    assertFamily(req.user, fid, 'read');
    const q = z.object({ level: z.enum(['debug', 'info', 'warn', 'error']).optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }).parse(req.query);
    const r = await db.query(
      `SELECT id, level, tag, message, device_time AS "deviceTime", created_at AS "createdAt" FROM device_logs
        WHERE device_id = $1 AND family_id = $2 AND ($3::text IS NULL OR level = $3) ORDER BY id DESC LIMIT $4`, [did, fid, q.level ?? null, q.limit]);
    return { logs: r.rows };
  });
}
