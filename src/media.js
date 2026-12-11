/* ============================================================
   functions/media/[key].js — تقديم الصور والفيديو المرفوعة
   المفاتيح: <uuid>.jpg | .mp4 | .webm
   الصور والفيديو: R2 أولاً إن وُجد ربط MEDIA، ثم الرجوع لـD1 للملفات القديمة (media / media_v).
   فيديو D1: أجزاء base64 في جدول media_v، مع دعم Range (ضروري لتشغيل الفيديو وتقديمه في iPhone).
   ============================================================ */
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|mp4|webm)$/;
const TYPES = { jpg: 'image/jpeg', mp4: 'video/mp4', webm: 'video/webm' };
const VCH = 524286;          /* بايت لكل جزء — يطابق VCH_CHARS_ في api.js */
const MAXR = 1048576;        /* أقصى حجم يُرجَع لطلب Range واحد (يحدّ من وقت المعالجة) */
const hdr = ext => ({ 'content-type': TYPES[ext], 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' });

async function serveVideo(ctx, key, ext, withBody) {
  const { env, request } = ctx;
  if (!env.DB) return new Response('Not found', { status: 404 });
  let head; try { head = await env.DB.prepare('SELECT size FROM media_v WHERE k = ? AND n = 0').bind(key).first(); } catch (e) { head = null; }
  if (!head) return new Response('Not found', { status: 404 });
  const size = Number(head.size), h = new Headers(hdr(ext));
  h.set('accept-ranges', 'bytes'); h.set('etag', '"' + key + '"');
  let start = 0, end = size - 1, status = 200;
  const rg = request.headers.get('range'), mm = rg && /^bytes=(\d*)-(\d*)$/.exec(rg);
  if (mm && (mm[1] || mm[2])) {
    if (mm[1] === '') start = Math.max(0, size - Number(mm[2]));
    else { start = Number(mm[1]); if (mm[2] !== '') end = Math.min(end, Number(mm[2])); }
    if (start > end || start >= size) { h.set('content-range', 'bytes */' + size); return new Response(null, { status: 416, headers: h }); }
    end = Math.min(end, start + MAXR - 1);
    status = 206; h.set('content-range', 'bytes ' + start + '-' + end + '/' + size);
  }
  const len = end - start + 1; h.set('content-length', String(len));
  if (!withBody) return new Response(null, { status, headers: h });
  const rows = (await env.DB.prepare('SELECT n, data FROM media_v WHERE k = ? AND n BETWEEN ? AND ? ORDER BY n').bind(key, Math.floor(start / VCH), Math.floor(end / VCH)).all()).results || [];
  const out = new Uint8Array(len);
  for (const r of rows) {
    const bin = atob(r.data), base = r.n * VCH, from = Math.max(start, base), to = Math.min(end, base + bin.length - 1);
    for (let p = from; p <= to; p++) out[p - start] = bin.charCodeAt(p - base);
  }
  return new Response(out, { status, headers: h });
}

/* R2: الصور والفيديو، مع دعم Range الأصلي (ضروري لتشغيل الفيديو في iPhone) */
async function fromR2(ctx, key, ext, withBody) {
  const { env, request } = ctx;
  const h = new Headers(hdr(ext)); h.set('accept-ranges', 'bytes');
  if (!withBody) {
    const o = await env.MEDIA.head(key); if (!o) return null;
    if (o.httpMetadata && o.httpMetadata.contentType === 'image/png') h.set('content-type', 'image/png');
    if (o.httpEtag) h.set('etag', o.httpEtag);
    h.set('content-length', String(o.size));
    return new Response(null, { status: 200, headers: h });
  }
  const wantRange = !!request.headers.get('range');
  let o;
  try { o = await env.MEDIA.get(key, wantRange ? { onlyIf: request.headers, range: request.headers } : { onlyIf: request.headers }); }
  catch (e) { o = await env.MEDIA.get(key, { onlyIf: request.headers }); }
  if (!o) return null;
  if (o.httpMetadata && o.httpMetadata.contentType === 'image/png') h.set('content-type', 'image/png');
  if (o.httpEtag) h.set('etag', o.httpEtag);
  if (!('body' in o) || o.body == null) return new Response(null, { status: 304, headers: h });
  if (wantRange && o.range) {
    const off = o.range.offset != null ? o.range.offset : 0, len = o.range.length != null ? o.range.length : o.size - off;
    h.set('content-range', 'bytes ' + off + '-' + (off + len - 1) + '/' + o.size); h.set('content-length', String(len));
    return new Response(o.body, { status: 206, headers: h });
  }
  h.set('content-length', String(o.size));
  return new Response(o.body, { status: 200, headers: h });
}

async function serve(ctx, withBody) {
  const { env, params, request } = ctx;
  const key = String(Array.isArray(params.key) ? params.key[0] : params.key || '');
  if (!KEY_RE.test(key)) return new Response('Not found', { status: 404 });
  const ext = key.split('.').pop();
  if (env.MEDIA) { const r = await fromR2(ctx, key, ext, withBody); if (r) return r; }   /* الجديد في R2 */
  if (ext !== 'jpg') return serveVideo(ctx, key, ext, withBody);                         /* القديم في D1 */
  const HDR = hdr('jpg');
  if (!env.DB) return new Response('Not found', { status: 404 });
  const etag = '"' + key + '"', h = new Headers(HDR); h.set('etag', etag);
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: h });
  let row; try { row = await env.DB.prepare('SELECT data FROM media WHERE k = ?').bind(key).first(); } catch (e) { row = null; }
  if (!row) return new Response('Not found', { status: 404 });
  const bin = atob(row.data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (bytes[0] === 0x89 && bytes[1] === 0x50) h.set('content-type', 'image/png');
  h.set('content-length', String(bytes.length));
  return new Response(withBody ? bytes : null, { status: 200, headers: h });
}
export const onRequestGet = ctx => serve(ctx, true);
export const onRequestHead = ctx => serve(ctx, false);
