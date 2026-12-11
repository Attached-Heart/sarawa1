/* ============================================================
   functions/api/[[path]].js — واجهة المجلة على Cloudflare Pages Functions (D1 + R2)
   بديل Code-1..5.gs — كامل: القراءة والكتابة والإدارة والأعضاء والإشعارات ونشر فيسبوك.
   ============================================================ */

const KEYS = ['id','title','section','body','img','date','status','fb','author','subtitle','views','tags','breaking','pick','editor','updated','video','gallery','eventdate','place','acode','member'];
const GV_ = 'v25.0';
const STAFF_ = ['moderator', 'editor', 'chief', 'admin'];
/* المدير (admin): كل صلاحيات المالك، لكنه لا يستطيع حذف المالك أو حظره أو تقييده أو تغيير دوره أو تعديل حسابه */
const TOP_ = r => r === 'owner' || r === 'admin';
const CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/* ---- ردود JSON ---- */
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/* ---- D1 ---- */
const all = async (env, sql, ...b) => (await env.DB.prepare(sql).bind(...b).all()).results || [];
const one = (env, sql, ...b) => env.DB.prepare(sql).bind(...b).first();
const run = (env, sql, ...b) => env.DB.prepare(sql).bind(...b).run();
/* خلية فارغة في الشيت كانت '' وليست null */
const nz = o => { const r = {}; for (const k in o) r[k] = o[k] == null ? '' : o[k]; return r; };

/* ---- kv: بديل ScriptProperties (exp=0) و CacheService (exp=ms) ---- */
async function kget(env, k) {
  const r = await one(env, 'SELECT v, exp FROM kv WHERE k = ?', k);
  if (!r) return null;
  if (r.exp && r.exp < Date.now()) return null;
  return r.v;
}
async function kset(env, k, v, ttlSec) {
  const exp = ttlSec ? Date.now() + ttlSec * 1000 : 0;
  await run(env, 'INSERT INTO kv(k, v, exp) VALUES(?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp', k, String(v), exp);
}
/* يحذف المفتاح ومفتاح عدد الأجزاء (k#n) معاً؛ حذف k#n يُبطل كاش JSON المقسّم */
async function kdel(env, ...ks) {
  if (!ks.length) return;
  const st = []; for (const k of ks) st.push(env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(k), env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(k + '#n'));
  await env.DB.batch(st);
}
/* كاش JSON مقسّم إلى أجزاء (حد الصف في D1 = 2MB): k#n = عدد الأجزاء، k#0.. = الأجزاء */
const CH_SZ = 300000;
async function cget(env, k) {
  const n = +(await kget(env, k + '#n')); if (!n || n > 90) return null;
  const keys = Array.from({ length: n }, (_, i) => k + '#' + i), now = Date.now(), m = {};
  (await all(env, `SELECT k, v, exp FROM kv WHERE k IN (${keys.map(() => '?').join(',')})`, ...keys)).forEach(r => { if (!r.exp || r.exp >= now) m[r.k] = r.v; });
  let s = ''; for (const x of keys) { if (m[x] == null) return null; s += m[x]; }
  try { return JSON.parse(s); } catch (e) { return null; }
}
async function cput(env, k, o, ttl) {
  const s = JSON.stringify(o), n = Math.max(1, Math.ceil(s.length / CH_SZ)), exp = Date.now() + (ttl || 600) * 1000;
  const ins = (key, v) => env.DB.prepare('INSERT INTO kv(k, v, exp) VALUES(?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp').bind(key, v, exp);
  const st = []; for (let i = 0; i < n; i++) st.push(ins(k + '#' + i, s.slice(i * CH_SZ, (i + 1) * CH_SZ)));
  st.push(ins(k + '#n', String(n)));
  await env.DB.batch(st);
}

/* ---- ختم النسخة (ver / aver): ينتهي بعد 6 ساعات ويُعاد توليده ذرّياً ---- */
async function stamp_(env, k) {
  const cur = await kget(env, k); if (cur) return cur; /* قراءة أولاً: لا كتابة إلا عند الغياب أو الانتهاء */
  const now = Date.now();
  await run(env, 'INSERT INTO kv(k, v, exp) VALUES(?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp WHERE kv.exp <> 0 AND kv.exp < ?', k, String(now), now + 21600000, now);
  return kget(env, k);
}
const ver_ = env => stamp_(env, 'ver'), aver_ = env => stamp_(env, 'aver');
async function bump_(env) { const n = String(Date.now()); await kset(env, 'ver', n, 21600); await kset(env, 'aver', n, 21600); }
const bumpA_ = env => kset(env, 'aver', String(Date.now()), 21600);

/* ---- التشفير ---- */
const enc = new TextEncoder(), dec = new TextDecoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const hash_ = async (salt, pass) => hex(await crypto.subtle.digest('SHA-256', enc.encode(salt + pass)));
/* مثل Utilities.base64EncodeWebSafe: يبقى حشو '=' */
const b64ws = bytes => { let s = ''; bytes.forEach(b => { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_'); };
const unb64ws = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const uh_ = async uid => 'u' + (await hash_('sr-u', String(uid))).slice(0, 12);

async function SK_(env) {
  if (env.SESSION_KEY) return env.SESSION_KEY;
  let k = await kget(env, 'SESSION_KEY');
  if (!k) {
    await run(env, 'INSERT INTO kv(k, v, exp) VALUES(?, ?, 0) ON CONFLICT(k) DO NOTHING', 'SESSION_KEY', crypto.randomUUID() + crypto.randomUUID());
    k = await kget(env, 'SESSION_KEY');
  }
  return k;
}
async function sig_(env, s) {
  const key = await crypto.subtle.importKey('raw', enc.encode(await SK_(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64ws(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(s))));
}
async function mkTok_(env, uid) { const b = b64ws(enc.encode(JSON.stringify({ u: uid, e: Date.now() + 30 * 864e5 }))); return 'm.' + b + '.' + await sig_(env, b); }
function safeEq(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }


/* ============ القيود المؤقتة على الأعضاء (عمود rs) والصلاحيات الدقيقة للإدارة ============ */
const RS_KINDS_ = { site: 'الموقع كله', msg: 'المراسلة بين الأعضاء', comment: 'التعليق', post: 'إرسال المشاركات', react: 'التفاعل والإعجاب', media: 'رفع الصور والفيديو', adm: 'مراسلة الإدارة' };
const RS_BASE_ = { site: 'حسابك محظور', msg: 'تم إيقاف المراسلة لحسابك', comment: 'تم إيقاف التعليق لحسابك', post: 'تم إيقاف إرسال المشاركات لحسابك', react: 'تم إيقاف التفاعل لحسابك', media: 'تم إيقاف رفع الصور والفيديو لحسابك', adm: 'تم إيقاف مراسلة الإدارة لحسابك' };
/* rs = JSON { النوع: { u: وقت الانتهاء ISO (فارغ = حتى يرفعه المشرف), r: السبب } } — المنتهي يُهمل تلقائيًا عند القراءة فيعود الحساب طبيعيًا بلا مهمة مجدولة */
function rsParse_(v) {
  let o = {}; try { o = JSON.parse(v || '{}') || {}; } catch (e) {}
  const now = Date.now(), a = {};
  for (const k of Object.keys(RS_KINDS_)) { const x = o[k]; if (x && typeof x === 'object' && (!x.u || Date.parse(x.u) > now)) a[k] = { u: x.u || '', r: String(x.r || '').slice(0, 200) }; }
  return a;
}
const fmtDt_ = iso => { try { return new Date(iso).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return String(iso); } };
const rsMsg_ = (m, k) => { const x = m && m.rs && m.rs[k]; return x ? RS_BASE_[k] + (x.u ? ' حتى ' + fmtDt_(x.u) : ' حتى إشعار آخر') + (x.r ? ' — السبب: ' + x.r : '') : ''; };
const rsErr_ = (m, k, code) => (m && m.rs && m.rs[k]) ? J({ error: rsMsg_(m, k), rs: k }, code || 200) : null;
async function rsSet_(env, uid, patch) {
  await ensureMemCols_(env);
  const x = await one(env, 'SELECT rs FROM "الأعضاء" WHERE uid = ?', String(uid)), cur = rsParse_(x && x.rs);
  for (const k of Object.keys(patch)) { if (patch[k]) cur[k] = patch[k]; else delete cur[k]; }
  await run(env, 'UPDATE "الأعضاء" SET rs = ? WHERE uid = ?', JSON.stringify(cur), String(uid));
  return cur;
}

/* مجموعات الصلاحيات: المجموعة ← الإجراءات التي تفتحها. المالك يملك الكل دائمًا. */
const PGRP_ = {
  arts: ['saveArticle', 'upload'], pub: ['delArticle'],
  coms: ['comList', 'comDel', 'comSet', 'comReply', 'replyComment', 'setStatus', 'delRow'],
  subs: ['setStatus', 'subEdit', 'delRow'],
  notice: ['sendNotice', 'delNotice'], fb: ['fbPost'], stats: ['stats'],
  mview: ['members', 'memInfo'], memail: [], mban: ['memBan', 'memRestrict', 'memUnrestrict'],
  msgs: ['msgThreads', 'msgThread', 'msgReply'], ads: ['saveConfig', 'upload']
};
/* مرتبة من الأدنى إلى الأعلى (ترتيب الأعمدة في جدول الصلاحيات) */
const PDEF_ = {
  ads: ['ads'],
  editor: ['arts'],
  moderator: ['coms', 'subs', 'mview', 'mban', 'msgs'],
  chief: ['arts', 'pub', 'coms', 'subs', 'notice', 'fb', 'stats', 'mview', 'memail', 'mban', 'msgs']
};
const has_ = (me, g) => !me.ps || me.ps.has(g);
/* null = المالك (كل شيء). غير ذلك Set: صلاحيات الدور (من الإعدادات أو الافتراضي) + إضافات/سحب خاص بالشخص */
async function perms_(env, me) {
  if (TOP_(me.role)) return null;
  let base = PDEF_[me.role] || [];
  try { const o = JSON.parse(await kget(env, 'perm_cfg') || '{}'); if (o && Array.isArray(o[me.role])) base = o[me.role].filter(g => Object.hasOwn(PGRP_, g)); } catch (e) {}
  const s = new Set(base);
  if (me.k) { try { const o = JSON.parse(await kget(env, 'up_' + me.k) || '{}') || {}; (o.g || []).forEach(g => Object.hasOwn(PGRP_, g) && s.add(g)); (o.d || []).forEach(g => s.delete(g)); } catch (e) {} }
  return s;
}

/* ---- الأعضاء والجلسات ---- */
async function mem_(env, uid) {
  const x = await one(env, 'SELECT * FROM "الأعضاء" WHERE uid = ?', String(uid));
  const rs = x ? rsParse_(x.rs) : {};
  return x ? { row: x._rowid + 1, uid: x.uid, name: x.name == null ? '' : x.name, email: x.email == null ? '' : x.email, avatar: x.avatar == null ? '' : x.avatar, role: x.role || 'member', status: (rs.site && x.status !== 'محذوف') ? 'محظور' : (x.status || 'نشط'), rs, last: x.last == null ? '' : x.last, delat: x.delat == null ? '' : String(x.delat) } : null;
}
/* آخر ظهور: يُحدَّث عند نشاط العضو، مرة كل دقيقتين كحد أقصى لتقليل الكتابة */
async function touch_(env, m) {
  if (m.status === 'محظور') return;
  if (Date.parse(m.last) > Date.now() - 12e4) return;
  const now = new Date().toISOString();
  try { await run(env, 'UPDATE "الأعضاء" SET last = ? WHERE uid = ?', now, m.uid); m.last = now; } catch (e) {}
}
async function memOf_(env, t) {
  const a = String(t || '').split('.');
  if (a.length !== 3 || a[0] !== 'm' || !safeEq(await sig_(env, a[1]), a[2])) return null;
  try { const o = JSON.parse(dec.decode(unb64ws(a[1]))); if (!(o.e > Date.now())) return null; const m = await mem_(env, o.u); if (m && m.status === 'محذوف') return null; /* حساب محذوف (موقوف): لا جلسات */ if (m) await touch_(env, m); return m; } catch (e) { return null; }
}
async function actor_(env, t) {
  t = String(t || ''); if (!t) return null;
  if (t.slice(0, 2) === 'm.') { const m = await memOf_(env, t); return m && Object.assign({ staff: STAFF_.indexOf(m.role) >= 0 }, m); }
  const s = await kget(env, 't_' + t); if (!s) return null;
  const o = JSON.parse(s);
  return { uid: 'a_' + o.u, name: o.name || o.u, email: '', avatar: '', role: o.role, status: 'نشط', staff: true };
}

/* ---- الإعدادات (كانت الإعدادات!A1) ---- */
async function cfg_(env) { const v = await kget(env, 'cfg'); if (!v) return {}; try { return JSON.parse(v) || {}; } catch (e) { return {}; } }

/* قفل القراءة: دائماً مفعّل، المحتوى للأعضاء المسجّلين فقط (لا زوار) */
async function lock_(env, t) {
  const a = await actor_(env, t);
  return !a || a.status === 'محظور';
}

/* ---- أكواد الأعضاء: 5 أحرف فريدة، بلا قفل: UPDATE ذرّي وإعادة المحاولة عند تعارض UNIQUE ---- */
function randCode_() {
  const b = new Uint8Array(5); crypto.getRandomValues(b);
  let c = ''; for (const x of b) c += CODE_ALPHA.charAt(x & 31); /* 32 حرفاً: بلا انحياز */
  return c;
}
async function ensureCodes_(env) {
  const rows = await all(env, `SELECT _rowid FROM "الأعضاء" WHERE (code IS NULL OR code = '') AND uid <> ''`);
  for (const r of rows) {
    for (let i = 0; i < 30; i++) {
      try { await run(env, `UPDATE "الأعضاء" SET code = ? WHERE _rowid = ? AND (code IS NULL OR code = '')`, randCode_(), r._rowid); break; }
      catch (e) { if (!/UNIQUE/i.test(String(e && (e.message || e)))) throw e; }
    }
  }
}

/* ---- المقالات ---- */
const obj_ = r => { const o = {}; KEYS.forEach(k => { o[k] = r[k] == null ? '' : r[k]; }); return o; };
/* المقالات المنشورة: كاش بمفتاح النسخة (ver) كما في الأصل — يتجدد عند كل bump_ */
async function pub_(env) {
  const k = 'pub@' + await ver_(env); let L = await cget(env, k);
  if (!L) {
    L = (await all(env, `SELECT * FROM "المقالات" WHERE status = 'منشور' ORDER BY _rowid`)).map(r => { const o = obj_(r); delete o.fb; return o; });
    /* شارة العضو: الاسم والصورة الحاليان من حسابه (لا يُرسَل المعرّف المشفَّر للزوار) */
    const MM = L.some(o => o.member) ? await memMap_(env) : null;
    L.forEach(o => { if (!o.member) return; let m = null; try { m = JSON.parse(o.member); } catch (e) {} o.member = m && m.h ? memPub_(MM[m.h], m.n) : ''; });
    /* صورة الكاتب الحالية من حسابه (عبر acode) لعرضها في رأس المقال */
    const codes = [...new Set(L.map(o => S_(o.acode)).filter(Boolean))].slice(0, 90);
    if (codes.length) {
      const AV = {};
      for (const r of await all(env, `SELECT code, avatar, status FROM "الأعضاء" WHERE code IN (${codes.map(() => '?').join(',')})`, ...codes)) AV[S_(r.code)] = r.status === 'محذوف' ? '' : S_(r.avatar);
      L.forEach(o => { if (o.acode) o.aav = AV[S_(o.acode)] || ''; });
    }
    await cput(env, k, L, 900);
  }
  const V = await viewsMap_(env);
  return L.map(o => (V[o.id] === undefined ? o : Object.assign({}, o, { views: V[o.id] })));
}
/* تواريخ المنشور فقط (خفيفة) — لحساب عدد المقالات الحيّة في استعلام ver الذي يتكرر كل دقيقة */
async function pubDates_(env) {
  const k = 'pubd@' + await ver_(env); let D = await cget(env, k);
  if (!D) { D = (await all(env, `SELECT date FROM "المقالات" WHERE status = 'منشور'`)).map(r => r.date == null ? '' : r.date); await cput(env, k, D, 900); }
  return D;
}
const live_ = L => L.filter(o => !(new Date(o.date) > new Date()));

/* ---- التفاعلات / الإشعارات ---- */
const RXK = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];
async function rx_(env, id) {
  const k = 'rx' + id; let o = await cget(env, k);
  if (!o) {
    const c = {};
    (await all(env, 'SELECT reaction, COUNT(*) AS n FROM "التفاعلات" WHERE id = ? GROUP BY reaction', String(id))).forEach(r => { c[r.reaction] = r.n; });
    const n = (await one(env, `SELECT COUNT(*) AS n FROM "التعليقات" WHERE ref = ? AND status = 'معتمد'`, String(id))).n;
    const sh = +(await kget(env, 'sh' + id)) || 0;
    o = { c, n, s: sh }; await cput(env, k, o, 300);
  }
  return o;
}
async function notifs_(env) {
  let L = await cget(env, 'notifs');
  if (!L) {
    L = (await all(env, 'SELECT * FROM "إشعارات الإدارة" ORDER BY _rowid DESC LIMIT 20')).map(r => ({ id: String(r.id), d: r.date == null ? '' : r.date, t: r.title == null ? '' : r.title, b: r.body == null ? '' : r.body, l: r.link == null ? '' : r.link }));
    await cput(env, 'notifs', L, 60);
  }
  return L;
}

/* ============ GET (doGet) ============ */
async function doGet(env, q) {
  const t = q.get('type'), id = q.get('id'), lk = await lock_(env, q.get('token'));
  if (t === 'ver' || t === 'boot') {
    if (t === 'ver') { const nowD = new Date(); return J({ v: (await ver_(env)) + ':' + (await pubDates_(env)).filter(d => !(new Date(d) > nowD)).length + (lk ? ':L' : '') }); }
    const L = live_(await pub_(env)), v = (await ver_(env)) + ':' + L.length + (lk ? ':L' : '');
    return J({ cfg: await cfg_(env), arts: lk ? [] : L, v, locked: lk ? 1 : 0 });
  }
  if (t === 'config') return J(await cfg_(env));
  if (t === 'status') {
    const r = await one(env, 'SELECT status, type FROM "المشاركات" WHERE ref = ? ORDER BY _rowid LIMIT 1', String(q.get('ref')));
    return J(r ? { status: r.status == null ? '' : r.status, type: r.type == null ? '' : r.type } : { status: 'غير موجود' });
  }
  if (t === 'notifs') return J(await notifs_(env));
  /* تبويب «مشاركات الأعضاء»: المشاركات المقبولة فقط، باسم العضو وصورته الحاليين */
  if (t === 'posts') {
    if (lk) return J([]);
    const k = 'posts@' + await ver_(env);
    let L = await cget(env, k);
    if (!L) {
      await ensurePostCol_(env);
      const MM = await memMap_(env);
      L = (await all(env, `SELECT ref, date, name, text, media, uid, art FROM "المشاركات" WHERE status IN ('مقبول', 'معتمد') AND uid IS NOT NULL AND uid != '' ORDER BY _rowid DESC LIMIT 60`)).map(r => {
        r = nz(r); const tx = S_(r.text), i = tx.indexOf('\n\n'), m = memPub_(MM[r.uid], r.name);
        return { ref: r.ref, date: r.date, title: i > 0 ? tx.slice(0, i) : '', text: i > 0 ? tx.slice(i + 2) : tx, md: S_(r.media).split(',').filter(x => MEDIA_KEY_.test(x)), name: m.n, av: m.av, c: m.c, art: S_(r.art) };
      });
      await cput(env, k, L, 900);
    }
    return J(L);
  }
  if (t === 'rx') return J(await rx_(env, id));
  if (t === 'rxall') {
    let o = await cget(env, 'rxall');
    if (!o) { o = {}; (await all(env, 'SELECT id, COUNT(*) AS n FROM "التفاعلات" GROUP BY id')).forEach(r => { o[r.id] = r.n; }); await cput(env, 'rxall', o, 300); }
    return J(o);
  }
  if (t === 'comments') {
    if (lk) return J([]);
    const k = 'cm' + id + '@' + await ver_(env);
    let L = await cget(env, k);
    if (!L) {
      await ensureCodes_(env);
      const CD = {};
      const OFFH = {};
      for (const r of await all(env, 'SELECT uid, code, status FROM "الأعضاء"')) { const hh = await uh_(r.uid); CD[hh] = r.code || ''; if (r.status === 'محذوف') OFFH[hh] = 1; }
      L = (await all(env, `SELECT * FROM "التعليقات" WHERE ref = ? AND status = 'معتمد' ORDER BY _rowid`, String(id))).map(r => {
        r = nz(r);
        const off = !!OFFH[r.uid];   /* حساب محذوف: يختفي اسمه وصورته ورابط ملفه من العرض العام فورًا */
        return { id: r.id || 'o' + r.date, parent: r.parent || '', date: r.date, name: off ? 'محذوف' : r.name, text: r.text, reply: r.reply || '', u: off ? '' : (r.uid || ''), c: off ? '' : (CD[r.uid] || ''), av: off ? '' : (r.avatar || '') };
      });
      await cput(env, k, L, 900);
    }
    return J(L);
  }
  return J(lk ? [] : live_(await pub_(env)));
}

/* ============ التفاعلات والمشاركة (react_ / share_) — بلا قفل: عبارات SQL ذرّية ============ */
async function react_(env, p) {
  const A = (await cfg_(env)).auth || {}, ac = await actor_(env, p.token), id = String(p.ref || '').slice(0, 20), k = String(p.text || '');
  if (p.token && !ac) return J({ error: 'expired' });
  if (ac && ac.status === 'محظور') return J({ error: 'حسابك محظور' });
  { const e = rsErr_(ac, 'react'); if (e) return e; }
  if (!ac) return J({ error: 'سجّل الدخول أولاً للتعبير بإعجابك' });
  const dv = ac ? await uh_(ac.uid) : String(p.contact || '').slice(0, 64);
  if (!id || !dv || (k !== 'none' && RXK.indexOf(k) < 0)) return J({ error: 'bad request' });
  if (k === 'none') await run(env, 'DELETE FROM "التفاعلات" WHERE id = ? AND device = ?', id, dv);
  else await run(env, 'INSERT INTO "التفاعلات"(id, device, reaction, date) VALUES(?, ?, ?, ?) ON CONFLICT(id, device) DO UPDATE SET reaction = excluded.reaction, date = excluded.date', id, dv, k, new Date().toISOString());
  await kdel(env, 'rx' + id, 'rxall');
  return J(await rx_(env, id));
}
async function share_(env, p) {
  const id = String(p.ref || '').slice(0, 20); if (!id) return J({ error: 'bad request' });
  await run(env, `INSERT INTO kv(k, v, exp) VALUES(?, '1', 0) ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + 1`, 'sh' + id);
  await kdel(env, 'rx' + id);
  return J(await rx_(env, id));
}

/* ============ عدّاد مشاهدات الموضوعات ============
   كان العدّاد يُعرض فقط ولا يوجد أي كود يزيده. الآن: مشاهدة واحدة لكل عضو لكل موضوع كل 24 ساعة،
   بزيادة ذرّية في عمود views، ولا تُحتسب المشاهدة بلا جلسة صالحة ولا من الروبوتات ولا لموضوع غير منشور. */
const BOT_ = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|monitor/i;
const viewsMap_ = async env => {
  let V = await cget(env, 'vwall');
  if (!V) { V = {}; (await all(env, `SELECT id, views FROM "المقالات" WHERE status = 'منشور'`)).forEach(r => { V[r.id] = Math.max(0, parseInt(r.views, 10) || 0); }); await cput(env, 'vwall', V, 60); }
  return V;
};
async function view_(env, p) {
  const id = parseInt(p.ref, 10);
  if (!(id > 0)) return J({ error: 'bad request' });
  if (BOT_.test(String(p.__ua || ''))) return J({ ok: 0 });
  const ac = await actor_(env, p.token);
  if (!ac || ac.status === 'محظور') return J({ ok: 0 });
  const first = await claim_(env, 'vw' + id + '_' + await uh_(ac.uid), 86400);
  let r = null;
  if (first) r = await one(env, `UPDATE "المقالات" SET views = COALESCE(CAST(views AS INTEGER), 0) + 1 WHERE id = ? AND status = 'منشور' RETURNING views`, id);
  if (!r) r = await one(env, `SELECT views FROM "المقالات" WHERE id = ? AND status = 'منشور'`, id);
  if (!r) return J({ ok: 0 });
  return J({ ok: 1, views: Math.max(0, parseInt(r.views, 10) || 0), counted: first && 1 || 0 });
}

/* ============ POST (doPost) ============ */
const SUBMIT_TABLE = { 'تصويت': 'الاستطلاع', 'اشتراك': 'الاشتراكات', 'تعليق': 'التعليقات', 'نقرة إعلان': 'الأحداث' };
async function doPost(env, request) {
  let p; try { p = JSON.parse(await request.text()); } catch (e) { return J({ error: 'bad request' }, 400 ); }
  if (!p || typeof p !== 'object') return J({ error: 'bad request' }, 400);
  p.__ua = String(request.headers.get('user-agent') || '').slice(0, 200);
  p.__origin = new URL(request.url).origin; /* يُحدَّد من الطلب نفسه ويُلغي أي قيمة من العميل */
  if (p.action === 'fbCron') return fbCron_(env, p); /* مفتاح CRON_KEY فقط، بلا جلسة */
  if (p.action) return Object.hasOwn(MEMA_, p.action) ? MEMA_[p.action](env, p) : admin_(env, p);
  if (p.type === 'تفاعل') return react_(env, p);
  if (p.type === 'عد_مشاركة') return share_(env, p);
  if (p.type === 'مشاهدة') return view_(env, p);
  const map = SUBMIT_TABLE;
  const s = (x, n) => String(x || '').slice(0, n);
  const isC = p.type === 'تعليق', A = isC ? ((await cfg_(env)).auth || {}) : {};
  let mem = null;
  if (isC) {
    if (p.token) {
      mem = await actor_(env, p.token); if (!mem) return J({ error: 'expired' });
      if (mem.status === 'محظور') return J({ error: 'حسابك محظور من التعليق' });
      { const e = rsErr_(mem, 'comment'); if (e) return e; }
      p.name = mem.name; p.contact = mem.email || mem.uid;
    } else return J({ error: 'سجّل الدخول أولاً للتعليق' });
  }
  let pu = '';
  /* المشاركات: بيانات العضو تُؤخذ من حسابه لا من النموذج، والعنوان يُحفظ أول سطر في النص */
  if (!isC && !map[p.type] && p.type !== 'اشتراك') {
    const pm = await memOf_(env, p.token);
    if (!pm) return J({ error: 'سجّل الدخول أولاً لإرسال مشاركة' });
    if (pm.status === 'محظور') return J({ error: 'حسابك محظور' });
    { const e = rsErr_(pm, 'post'); if (e) return e; }
    const ttl = String(p.title || '').replace(/\s+/g, ' ').trim().slice(0, 120), body = String(p.text || '').trim();
    if (!ttl || !body) return J({ error: 'يرجى استكمال الحقول المطلوبة' });
    pu = await uh_(pm.uid); p.name = pm.name; p.contact = pm.email || pm.phone || pm.uid; p.text = ttl + '\n\n' + body;
  }
  const need = isC ? [p.name, p.text] : p.type === 'اشتراك' ? [/@/.test(p.contact) && p.contact] : map[p.type] ? [1] : [p.name, p.contact, p.text];
  if (need.some(x => !String(x || '').trim())) return J({ error: 'يرجى استكمال الحقول المطلوبة' });
  let mk = [];
  if (p.media && !isC && !map[p.type]) {
    const mm = await memOf_(env, p.token);
    if (!mm) return J({ error: 'سجّل الدخول لإرفاق صور أو فيديو' });
    if (mm.status === 'محظور') return J({ error: 'حسابك محظور' });
    { const e = rsErr_(mm, 'media'); if (e) return e; }
    const mr = await mediaKeys_(env, p.media, 'mediaPosts', 4); if (mr.err) return J({ error: mr.err });
    mk = mr.list;
  }
  const auto = !!mem && (mem.staff || A.auto === 'نعم'), cid = 'c' + crypto.randomUUID().slice(0, 8);
  const tbl = map[p.type] || 'المشاركات', ref = s(p.ref, 40), status = auto ? 'معتمد' : 'جديد';
  const base = [ref, p.date == null ? '' : p.date, p.type == null ? '' : p.type, s(p.name, 100), s(p.contact, 150), s(p.text, 3000), status];
  if (isC) await run(env, 'INSERT INTO "التعليقات"(ref, date, type, name, contact, text, status, reply, id, parent, uid, avatar) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ...base, '', cid, s(p.parent, 60), mem ? await uh_(mem.uid) : '', mem ? mem.avatar : '');
  else if (mk.length || pu) { await ensurePostCol_(env); await run(env, 'INSERT INTO "المشاركات"(ref, date, type, name, contact, text, status, media, uid) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)', ...base, mk.join(','), pu); }
  else await run(env, `INSERT INTO "${tbl}"(ref, date, type, name, contact, text, status) VALUES(?, ?, ?, ?, ?, ?, ?)`, ...base);
  if (auto) await kdel(env, 'cm' + ref + '@' + await ver_(env), 'rx' + ref);
  if (!map[p.type] || isC || p.type === 'اشتراك') await bumpA_(env);
  return J({ ok: 1, ref: p.ref, auto, id: cid });
}

/* ============ الأدوار ودخول الإدارة (Code-3 07-roles-login) ============ */
const ROLES = {
  owner: ['*'],
  admin: ['*'],
  chief: ['getAll', 'ver', 'stats', 'saveArticle', 'delArticle', 'setStatus', 'subEdit', 'delRow', 'replyComment', 'upload', 'sendNotice', 'delNotice', 'fbPost', 'comList', 'comDel', 'comSet', 'comReply', 'members', 'memInfo', 'memBan', 'msgThreads', 'msgThread', 'msgReply'],
  editor: ['getAll', 'ver', 'saveArticle', 'upload'],
  moderator: ['getAll', 'ver', 'setStatus', 'subEdit', 'delRow', 'replyComment', 'comList', 'comDel', 'comSet', 'comReply', 'members', 'memInfo', 'memBan', 'msgThreads', 'msgThread', 'msgReply'],
  ads: ['getAll', 'ver', 'saveConfig', 'upload']
};
const S_ = x => x == null ? '' : String(x);
const log_ = (env, u, a, r) => run(env, 'INSERT INTO "السجل"(date, user, action, ref) VALUES(?, ?, ?, ?)', new Date().toISOString(), S_(u), S_(a), typeof r === 'number' ? r : S_(r));

async function login_(env, p) {
  const u = String(p.user || '').trim().toLowerCase(), fk = 'f_' + u, fails = +(await kget(env, fk)) || 0;
  if (fails >= 10) return J({ error: 'محاولات كثيرة، حاول بعد 15 دقيقة' });
  const key = env.ADMIN_KEY;
  let role = null, name = u;
  if (u === 'admin' && key && typeof p.pass === 'string' && safeEq(p.pass, String(key))) { role = 'owner'; name = 'المالك'; }
  else {
    const r = await one(env, `SELECT * FROM "المستخدمين" WHERE lower(username) = ? AND (active IS NULL OR active <> 'لا')`, u);
    if (r) { const a = String(r.password == null ? '' : r.password).split(':'); if (a.length > 1 && await hash_(a[0], String(p.pass)) === a[1]) { role = r.role; name = r.name || u; } }
  }
  if (!role || !Object.hasOwn(ROLES, role)) {
    const now = Date.now();
    await run(env, `INSERT INTO kv(k, v, exp) VALUES(?, '1', ?) ON CONFLICT(k) DO UPDATE SET v = CASE WHEN kv.exp <> 0 AND kv.exp < ? THEN '1' ELSE CAST(kv.v AS INTEGER) + 1 END, exp = excluded.exp`, fk, now + 900000, now);
    return J({ error: 'بيانات الدخول غير صحيحة' });
  }
  await kdel(env, fk);
  const token = crypto.randomUUID() + crypto.randomUUID();
  await kset(env, 't_' + token, JSON.stringify({ u, role, name }), 21600);
  await log_(env, u, 'login');
  const ps = await perms_(env, { role, k: 'a_' + u });
  const acts = ps ? ['getAll', 'ver'].concat([...ps].flatMap(g => PGRP_[g])) : ROLES[role];
  return J({ token, role, name, acts: [...new Set(acts)] });
}

/* ---- فيسبوك: قراءة الإعدادات والسجل (النشر نفسه في الخطوة 8) ---- */
async function fbCfg_(env) {
  const g = async (k) => { const v = await kget(env, k); return v != null ? v : (env[k] == null ? '' : String(env[k])); };
  return { id: await g('FB_PAGE_ID'), tok: await g('FB_TOKEN'), site: await g('SITE_URL'), auto: (await g('FB_AUTO')) === '1' };
}
async function fbInfo_(env, check) {
  const c = await fbCfg_(env), o = { configured: !!(c.id && c.tok), id: c.id, site: c.site, auto: c.auto };
  if (check && o.configured) {
    try { const r = await fetch('https://graph.facebook.com/' + GV_ + '/' + c.id + '?fields=name&access_token=' + encodeURIComponent(c.tok)), j = await r.json(); if (j.error) o.error = j.error.message; else o.name = j.name; } catch (e) { o.error = String(e.message || e); }
  }
  return o;
}
async function fbDone_(env) { const o = {}; (await all(env, 'SELECT id, post_id FROM "نشر فيسبوك" ORDER BY _rowid')).forEach(r => { if (r.post_id) o[String(r.id)] = String(r.post_id); }); return o; }

/* ============ نشر فيسبوك (Code-2 03-facebook) والإشعارات (noticeH_) ============ */
async function fbCall_(env, path, payload) {
  const c = await fbCfg_(env), r = await fetch('https://graph.facebook.com/' + GV_ + '/' + path, { method: 'POST', body: new URLSearchParams(Object.assign({}, payload, { access_token: c.tok })) });
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok || j.error) throw new Error(j.error ? j.error.message : 'HTTP ' + r.status);
  return j;
}
const fbLog_ = (env, id, post, err) => run(env, 'INSERT INTO "نشر فيسبوك"(id, date, post_id, error) VALUES(?, ?, ?, ?)', S_(id), new Date().toISOString(), post || '', err || '');
async function fbPublish_(env, a, origin) {
  const c = await fbCfg_(env); if (!c.id || !c.tok) throw new Error('لم يتم ربط فيسبوك بعد');
  const strip = x => String(x || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  let sum = strip(a.subtitle) || strip(a.body); if (sum.length > 220) sum = sum.slice(0, 220) + '…';
  const site = String(c.site || origin || '').replace(/#.*$/, ''), link = site ? site + '#a-' + a.id : '', msg = a.title + (sum ? '\n\n' + sum : '');
  let j = null;
  if (/^https:\/\//.test(a.img || '')) { try { j = await fbCall_(env, c.id + '/photos', { url: String(a.img).replace(/=w\d+$/, ''), caption: msg + (link ? '\n\n' + link : '') }); } catch (e) { j = null; } }
  if (!j) j = await fbCall_(env, c.id + '/feed', link ? { message: msg, link } : { message: msg });
  return j.post_id || j.id || '';
}
/* النشر التلقائي: يُستدعى كل 10 دقائق من Worker الجدولة (cron/worker.js) عبر الإجراء fbCron */
export async function fbAuto_(env, origin) {
  const c = await fbCfg_(env); if (!c.auto) return { skipped: 1 };
  if (!await claim_(env, 'fb_lock', 120)) return { busy: 1 };
  try {
    const since = +(await kget(env, 'FB_SINCE')) || 0, seen = new Set((await all(env, 'SELECT id FROM "نشر فيسبوك"')).map(r => String(r.id)));
    const L = live_(await pub_(env)).filter(a => !seen.has(String(a.id)) && Math.max(+new Date(a.date) || 0, +new Date(a.updated) || 0) >= since - 864e5)
      .sort((x, y) => new Date(x.date) - new Date(y.date)).slice(0, 3);
    for (const a of L) { try { await fbLog_(env, a.id, await fbPublish_(env, a, origin), ''); } catch (e) { await fbLog_(env, a.id, '', String(e.message || e)); } }
    return { posted: L.length };
  } finally { await kdel(env, 'fb_lock'); }
}
async function fbCron_(env, p) {
  const k = String(env.CRON_KEY || '');
  if (!k || typeof p.key !== 'string' || !safeEq(p.key, k)) return J({ error: 'forbidden' }, 403);
  return J(Object.assign({ ok: 1 }, await fbAuto_(env, p.__origin)));
}
async function fbH_(env, p, me) {
  switch (p.action) {
    case 'fbSave': {
      if (p.pageId) await kset(env, 'FB_PAGE_ID', String(p.pageId).trim(), 0);
      if (p.fbToken) await kset(env, 'FB_TOKEN', String(p.fbToken).trim(), 0); /* ليس p.token: ذاك رمز جلسة الإدارة */
      if (p.site != null) await kset(env, 'SITE_URL', String(p.site).trim(), 0);
      return J({ ok: 1, fb: await fbInfo_(env, true) });
    }
    case 'fbStatus': return J({ fb: await fbInfo_(env, true) });
    case 'fbAuto': {
      const c = await fbCfg_(env); if (p.on && !(c.id && c.tok)) return J({ error: 'اربط فيسبوك أولاً' });
      await kset(env, 'FB_AUTO', p.on ? '1' : '0', 0); if (p.on) await kset(env, 'FB_SINCE', String(Date.now()), 0);
      return J({ ok: 1, fb: await fbInfo_(env, false) });
    }
    case 'fbPost': {
      const r = await one(env, 'SELECT * FROM "المقالات" WHERE id = ?', String(p.id)); if (!r) return J({ error: 'المقال غير موجود' });
      const a = obj_(r); if (a.status !== 'منشور') return J({ error: 'انشر المقال أولاً' });
      if (!await claim_(env, 'fb_lock', 120)) return J({ error: 'عملية نشر جارية، حاول بعد لحظات' });
      try {
        if ((await fbDone_(env))[String(a.id)] && !p.force) return J({ error: 'نُشر هذا الخبر على فيسبوك من قبل' });
        try { const post = await fbPublish_(env, a, p.__origin); await fbLog_(env, a.id, post, ''); return J({ ok: 1, post }); }
        catch (e) { await fbLog_(env, a.id, '', String(e.message || e)); return J({ error: 'فيسبوك: ' + (e.message || e) }); }
      } finally { await kdel(env, 'fb_lock'); }
    }
  }
}
async function noticeH_(env, p, me) {
  switch (p.action) {
    case 'sendNotice': {
      const n = p.n || {}, t = String(n.title || '').trim().slice(0, 100), b = String(n.body || '').trim().slice(0, 2000), l = String(n.link || '').trim().slice(0, 500);
      if (!t) return J({ error: 'العنوان مطلوب' });
      if (l && !/^https?:\/\/\S+$/i.test(l) && !/^#[\w-]+$/.test(l)) return J({ error: 'الرابط غير صالح' });
      await run(env, 'INSERT INTO "إشعارات الإدارة"(id, date, title, body, link, status) VALUES(?, ?, ?, ?, ?, ?)', 'n' + crypto.randomUUID().slice(0, 7), new Date().toISOString(), t, b, l, 'نشط');
      await kdel(env, 'notifs');
      return J({ ok: 1 });
    }
    case 'delNotice':
      await run(env, 'DELETE FROM "إشعارات الإدارة" WHERE id = ?', String(p.id));
      await kdel(env, 'notifs');
      return J({ ok: 1 });
  }
}

/* ============ موزّع الإدارة (Code-4 08-admin-router) ============ */
const OWN_ONLY_ = ['fbSave', 'fbStatus', 'fbAuto', 'mediaList', 'mediaDel', 'mediaPurge'];
const MUT = ['saveArticle', 'delArticle', 'saveConfig', 'setStatus', 'subEdit', 'delRow', 'replyComment', 'comDel', 'comSet', 'comReply'];
async function admin_(env, p) { const r = await run_(env, p); if (MUT.indexOf(p.action) >= 0) await bump_(env); return r; }
async function run_(env, p) {
  if (p.action === 'login') return login_(env, p);
  let me;
  if (String(p.token).slice(0, 2) === 'm.') {
    const m = await memOf_(env, p.token);
    if (!m || m.status === 'محظور') return J({ error: 'expired' });
    me = { u: m.uid, role: m.role, name: m.name, k: 'm_' + m.uid };
  } else {
    const s = await kget(env, 't_' + p.token);
    if (!s) return J({ error: 'expired' });
    me = JSON.parse(s);
    if (me.u !== 'admin') {
      const r = await one(env, `SELECT role FROM "المستخدمين" WHERE lower(username) = ? AND (active IS NULL OR active <> 'لا')`, S_(me.u));
      if (!r) return J({ error: 'expired' });
      me.role = r.role;
    }
  }
  if (!me.k) me.k = 'a_' + String(me.u).toLowerCase();
  const NOPE = J({ error: 'ليست لديك صلاحية لهذا الإجراء' });
  if (!Object.hasOwn(ROLES, me.role)) return NOPE;
  me.ps = await perms_(env, me);   /* null = المالك */
  if (me.ps) {
    if (p.action !== 'getAll' && p.action !== 'ver' && ![...me.ps].some(g => PGRP_[g].indexOf(p.action) >= 0)) return NOPE;
    if ((p.action === 'setStatus' || p.action === 'delRow') && !me.ps.has(p.sheet === 'التعليقات' ? 'coms' : 'subs')) return NOPE;
  }
  if (['getAll', 'ver', 'stats', 'comList', 'members', 'msgThreads', 'msgThread'].indexOf(p.action) < 0) await log_(env, me.u, p.action, p.id || (p.a && p.a.id) || p.sheet || p.u || (p.uid ? p.uid + (p.kind ? ' ' + p.kind : '') : '') || '');
  /* للمالك فقط (لا المدير ولا غيره): ربط فيسبوك وإدارة ملفات الوسائط على R2 */
  if (OWN_ONLY_.indexOf(p.action) >= 0 && me.role !== 'owner') return J({ error: 'هذا الإجراء للمالك فقط' });
  const HS = [statsH_, settingsH_, articlesH_, commentsH_, membersH_, staffH_, fbH_, noticeH_, msgH_, permH_, mediaH_];
  for (const h of HS) { const r = await h(env, p, me); if (r) return r; }
  return J({ error: 'unknown action' });
}

const SUBC = ['ref', 'date', 'type', 'name', 'contact', 'text', 'status'];
const COMC = SUBC.concat(['reply', 'id', 'parent', 'uid', 'avatar']);
/* withRow_: صفوف بأرقام الشيت (أول صف بيانات = 2) = _rowid + 1 */
const withRow_ = async (env, t, cols) => (await all(env, `SELECT * FROM "${t}" ORDER BY _rowid`)).map(x => ({ row: x._rowid + 1, r: cols.map(c => x[c] == null ? '' : x[c]) }));
const cnt_ = async (env, sql, ...b) => (await one(env, sql, ...b)).n;

async function settingsH_(env, p, me) {
  switch (p.action) {
    case 'ver': return J({ v: await aver_(env) });
    case 'getAll': {
      const r = me.role, ps = me.ps, has = g => !ps || ps.has(g), o = { role: r, name: me.name, v: await aver_(env), perms: ps ? [...ps] : ['*'] };
      if (has('ads')) o.cfg = await cfg_(env);
      if (has('arts') || has('pub')) o.arts = (await all(env, 'SELECT * FROM "المقالات" ORDER BY _rowid')).map(obj_);
      if (has('arts') || has('pub')) { /* عدد التفاعلات والتعليقات المعتمدة والمشاركات لكل مقال: [تفاعلات، تعليقات، مشاركات] */
        const st = {}, at = id => st[id] || (st[id] = [0, 0, 0]);
        (await all(env, 'SELECT id, COUNT(*) AS n FROM "التفاعلات" GROUP BY id')).forEach(r => { at(String(r.id))[0] = r.n; });
        (await all(env, `SELECT ref, COUNT(*) AS n FROM "التعليقات" WHERE status = 'معتمد' GROUP BY ref`)).forEach(r => { at(String(r.ref))[1] = r.n; });
        (await all(env, `SELECT k, v FROM kv WHERE k GLOB 'sh[0-9]*'`)).forEach(r => { at(String(r.k).slice(2))[2] = parseInt(r.v, 10) || 0; });
        o.ast = st;
      }
      if (has('subs')) o.subs = await withRow_(env, 'المشاركات', SUBC.concat(['media', 'pend', 'art']));
      if (has('coms')) o.coms = await withRow_(env, 'التعليقات', COMC);
      if (has('stats')) {
        o.stats = {
          pub: await cnt_(env, `SELECT COUNT(*) AS n FROM "المقالات" WHERE status = 'منشور'`),
          draft: await cnt_(env, `SELECT COUNT(*) AS n FROM "المقالات" WHERE status IS NOT 'منشور'`),
          pc: await cnt_(env, `SELECT COUNT(*) AS n FROM "التعليقات" WHERE status = 'جديد'`),
          ns: await cnt_(env, `SELECT COUNT(*) AS n FROM "المشاركات" WHERE status = 'جديد'`),
          subs: await cnt_(env, 'SELECT COUNT(*) AS n FROM "الاشتراكات"'),
          votes: await cnt_(env, 'SELECT COUNT(*) AS n FROM "الاستطلاع"'),
          clicks: await cnt_(env, `SELECT COUNT(*) AS n FROM "الأحداث" WHERE type = 'نقرة إعلان'`)
        };
      }
      if (has('notice')) o.notices = (await all(env, 'SELECT * FROM "إشعارات الإدارة" ORDER BY _rowid DESC')).map(x => ({ id: S_(x.id), date: S_(x.date), title: S_(x.title), body: S_(x.body), link: S_(x.link) }));
      if (has('fb')) { o.fbp = await fbDone_(env); o.fb = await fbInfo_(env, false); }
      if (!ps) {
        o.log = (await all(env, 'SELECT date, user, action, ref FROM "السجل" ORDER BY _rowid DESC LIMIT 100')).map(x => [S_(x.date), S_(x.user), S_(x.action), x.ref == null ? '' : x.ref]);
        o.users = (await all(env, 'SELECT * FROM "المستخدمين" ORDER BY _rowid')).map(x => ({ u: S_(x.username), role: S_(x.role), active: S_(x.active), name: S_(x.name) }));
      }
      return J(o);
    }
    case 'saveConfig': {
      if (!p.cfg || typeof p.cfg !== 'object') return J({ error: 'bad request' });
      let c = p.cfg;
      if (!TOP_(me.role)) { c = await cfg_(env); c.ads = p.cfg.ads; }
      else if (me.role !== 'owner') { const old = await cfg_(env); if (old.auth === undefined) delete c.auth; else c.auth = old.auth; if (old.dalil === undefined) delete c.dalil; else c.dalil = old.dalil; }   /* ربط الدخول ودليل صراوة للمالك فقط */
      if (me.role === 'owner' && c.dalil !== undefined) {   /* تنظيف إعدادات دليل صراوة */
        const d = (c.dalil && typeof c.dalil === 'object') ? c.dalil : {}, b = v => v === undefined ? undefined : ((+v === 0 || v === '') ? 0 : 1), u = String(d.url || '').trim(), ic = String(d.icon || '').trim();
        c.dalil = { top: b(d.top), menu: b(d.menu), url: /^https:\/\//.test(u) ? u.slice(0, 300) : '', icon: /^(https:\/\/|\/media\/)/.test(ic) ? ic.slice(0, 300) : '' };
      }
      await kset(env, 'cfg', JSON.stringify(c), 0);
      return J({ ok: 1 });
    }
  }
}

/* ============ إحصاءات اللوحة الرئيسية ============ */
async function statsH_(env, p, me) {
  if (p.action !== 'stats') return;
  const D = 30, day = v => { const d = new Date(v); return isNaN(d) ? '' : d.toISOString().slice(0, 10); };
  const days = []; for (let i = D - 1; i >= 0; i--) days.push(new Date(Date.now() - i * 864e5).toISOString().slice(0, 10));
  const idx = {}; days.forEach((d, i) => { idx[d] = i; });
  const ser = () => days.map(() => 0), bump = (a, v) => { const i = idx[day(v)]; if (i != null) a[i]++; };
  const com = ser(), mem = ser(), rx = ser(), sub = ser(), art = ser(), w = a => a.slice(-7).reduce((s, x) => s + x, 0);
  (await all(env, 'SELECT date FROM "التعليقات"')).forEach(r => bump(com, r.date));
  (await all(env, 'SELECT date FROM "التفاعلات"')).forEach(r => bump(rx, r.date));
  (await all(env, 'SELECT date FROM "الاشتراكات"')).forEach(r => bump(sub, r.date));
  (await all(env, `SELECT date FROM "المقالات" WHERE status = 'منشور'`)).forEach(r => bump(art, r.date));
  const M = { total: 0, google: 0, facebook: 0, email: 0, active: 0, banned: 0, staff: 0, act7: 0 };
  (await all(env, 'SELECT provider, role, status, created, last FROM "الأعضاء"')).forEach(r => {
    M.total++; bump(mem, r.created);
    if (r.provider === 'google') M.google++; else if (r.provider === 'email') M.email++; else M.facebook++;
    if (r.status === 'محذوف') M.deleted = (M.deleted || 0) + 1; else if (r.status === 'محظور') M.banned++; else M.active++;
    if (r.role && r.role !== 'member') M.staff++;
    if (r.last && Date.now() - new Date(r.last).getTime() < 7 * 864e5) M.act7++;
  });
  const n1 = async (sql) => { try { return (await one(env, sql)).n || 0; } catch (e) { return 0; } };
  const top = (await all(env, `SELECT id, title, section, views FROM "المقالات" WHERE status = 'منشور' ORDER BY CAST(views AS INTEGER) DESC LIMIT 6`)).map(r => ({ id: r.id, title: S_(r.title), section: S_(r.section), views: +r.views || 0 }));
  const T = {}; (await all(env, 'SELECT id, title FROM "المقالات"')).forEach(r => { T[r.id] = S_(r.title); });
  const topCom = (await all(env, `SELECT ref, COUNT(*) AS n FROM "التعليقات" GROUP BY ref ORDER BY n DESC LIMIT 5`)).map(r => ({ ref: r.ref, title: T[r.ref] || '', n: r.n }));
  const secs = (await all(env, `SELECT section AS k, COUNT(*) AS n FROM "المقالات" WHERE status = 'منشور' GROUP BY section ORDER BY n DESC LIMIT 8`)).map(r => [S_(r.k) || 'بدون قسم', r.n]);
  const rk = (await all(env, 'SELECT reaction AS k, COUNT(*) AS n FROM "التفاعلات" GROUP BY reaction ORDER BY n DESC')).map(r => [S_(r.k), r.n]);
  return J({
    days, ser: { com, mem, rx, sub, art },
    wk: { com: w(com), mem: w(mem), rx: w(rx), sub: w(sub), art: w(art) },
    tot: {
      views: await n1(`SELECT SUM(CAST(views AS INTEGER)) AS n FROM "المقالات"`),
      rx: await n1('SELECT COUNT(*) AS n FROM "التفاعلات"'),
      com: await n1('SELECT COUNT(*) AS n FROM "التعليقات"'),
      shares: await n1(`SELECT SUM(CAST(v AS INTEGER)) AS n FROM kv WHERE k GLOB 'sh[0-9]*'`),
      msgs: await n1('SELECT COUNT(*) AS n FROM "المراسلات"'),
      fbPosts: await n1('SELECT COUNT(*) AS n FROM "نشر فيسبوك" WHERE post_id IS NOT NULL AND post_id <> \'\'')
    },
    mem: M, top, topCom, secs, rk
  });
}

/* ============ المقالات (Code-4 09-admin-articles) ============ */
const artVal_ = v => v == null ? '' : typeof v === 'boolean' ? String(v) : typeof v === 'object' ? JSON.stringify(v) : v;
async function articlesH_(env, p, me) {
  switch (p.action) {
    case 'saveArticle': {
      const a = p.a; if (!a || typeof a !== 'object') return J({ error: 'bad request' });
      a.updated = new Date().toISOString();
      if (a.date && String(a.date).length > 10) { const dd = new Date(a.date); if (!isNaN(dd)) a.date = dd.toISOString(); }
      if (!has_(me, 'pub')) { a.status = 'مسودة'; a.breaking = ''; a.pick = ''; }
      /* الشارة تُبنى في الخادم من رقم المشاركة (mref) فقط، ولا تُقبل من النموذج مباشرة */
      await ensureArtCol_(env);
      let mref = null; delete a.member;
      if ('mref' in a && has_(me, 'pub')) {
        mref = S_(a.mref).slice(0, 40);
        if (mref) { const m = await subMember_(env, mref); if (!m) return J({ error: 'المشاركة غير موجودة أو ليست من عضو مسجّل' }); a.member = m; }
        else a.member = '';
      }
      delete a.mref;
      const cols = KEYS.filter(k => k !== 'id' && k !== 'views' && k in a);   /* views يُدار بالعدّ فقط، فلا يُكتب من نموذج التحرير */
      const setList = cols.map(k => `"${k}" = excluded."${k}"`).join(', ');
      const onConf = setList ? ` ON CONFLICT(id) DO UPDATE SET ${setList}${!has_(me, 'pub') ? ` WHERE "المقالات".status IS NOT 'منشور'` : ''}` : ' ON CONFLICT(id) DO NOTHING';
      const names = ['id'].concat(cols), vals = cols.map(k => artVal_(a[k]));
      if (!a.id) {
        /* id جديد = max+1 في عبارة واحدة، وإعادة المحاولة إذا تسابق طلبان (UNIQUE) */
        for (let i = 0; i < 8; i++) {
          try {
            const r = await one(env, `INSERT INTO "المقالات"(${names.map(n => `"${n}"`).join(', ')}) SELECT ${['COALESCE(MAX(id), 0) + 1'].concat(cols.map(() => '?')).join(', ')} FROM "المقالات" RETURNING id`, ...vals);
            await linkSub_(env, mref, r.id);
            return J({ ok: 1, id: r.id });
          } catch (e) { if (!/UNIQUE/i.test(String(e && (e.message || e)))) throw e; }
        }
        return J({ error: 'server error' }, 500);
      }
      const res = await run(env, `INSERT INTO "المقالات"(${names.map(n => `"${n}"`).join(', ')}) VALUES(${names.map(() => '?').join(', ')})${onConf}`, a.id, ...vals);
      if (!has_(me, 'pub') && !(res.meta && res.meta.changes)) return J({ error: 'لا يمكنك تعديل مقال منشور' });
      await linkSub_(env, mref, a.id);
      return J({ ok: 1, id: a.id });
    }
    case 'upload': {
      /* data = base64 خام لصورة JPEG (admin.html يرسمها على canvas ويحذف بادئة data:)، الحد 6,000,000 بايت بعد الفك */
      let b = typeof p.data === 'string' ? p.data.replace(/^data:[^,]*,/, '').replace(/\s+/g, '') : '';
      if (!b || !/^[A-Za-z0-9+/]+={0,2}$/.test(b) || b.length % 4 === 1) return J({ error: 'ملف الصورة غير صالح' });
      const size = Math.floor(b.length * 3 / 4) - (b.endsWith('==') ? 2 : b.endsWith('=') ? 1 : 0);
      const LIM = env.MEDIA ? 6000000 : 1400000; /* بلا R2: الصور في D1 وحد الصف 2MB */
      if (size > LIM) return J({ error: 'الصورة كبيرة جداً' });
      let bytes; try { bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0)); } catch (e) { return J({ error: 'ملف الصورة غير صالح' }); }
      const isPng = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47; /* PNG شفاف: يُحفظ بمفتاح .jpg ليبقى متوافقاً مع بقية الفحوص */
      if (bytes.length < 4 || (!isPng && (bytes[0] !== 0xFF || bytes[1] !== 0xD8 || bytes[2] !== 0xFF))) return J({ error: 'ملف الصورة غير صالح' });
      const key = crypto.randomUUID() + '.jpg';
      if (env.MEDIA) await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: isPng ? 'image/png' : 'image/jpeg' }, customMetadata: { name: String(p.name || 'img.jpg').slice(0, 80) } });
      else { /* مجاني بلا R2: تخزين الصورة (base64) في جدول media داخل D1 */
        await run(env, 'CREATE TABLE IF NOT EXISTS media (k TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT)');
        await run(env, 'INSERT INTO media(k, data, created) VALUES(?, ?, ?)', key, b, new Date().toISOString());
      }
      return J({ url: p.__origin + '/media/' + key });
    }
    case 'delArticle': {
      const old = await one(env, 'SELECT * FROM "المقالات" WHERE id = ?', String(p.id));
      await run(env, 'DELETE FROM "المقالات" WHERE id = ?', String(p.id));
      if (old) await mediaGc_(env, mediaKeysIn_(old));   /* حذف وسائط الخبر تلقائياً إن لم يستخدمها غيره */
      return J({ ok: 1 });
    }
  }
}

/* ============ التعليقات والمشاركات (Code-4 10-admin-comments) ============ */
/* أرقام الصفوف كما في الشيت: row = _rowid + 1، وعند الكتابة نترجمها (row - 1) */
const OKS = ['المشاركات', 'التعليقات'];
const rowId_ = r => +r - 1;
const cidExpr_ = `(CASE WHEN id IS NULL OR id = '' THEN 'o' || COALESCE(date, '') ELSE id END)`;
async function commentsH_(env, p, me) {
  switch (p.action) {
    case 'replyComment':
      if (!(p.row >= 2)) return J({ error: 'bad request' });
      await run(env, 'UPDATE "التعليقات" SET reply = ? WHERE _rowid = ?', String(p.text || '').slice(0, 500), rowId_(p.row));
      return J({ ok: 1 });
    case 'setStatus':
      if (OKS.indexOf(p.sheet) < 0) return J({ error: 'bad sheet' });
      await run(env, `UPDATE "${p.sheet}" SET status = ? WHERE _rowid = ?`, artVal_(p.status), rowId_(p.row));
      return J({ ok: 1 });
    case 'subEdit': { /* قبول أو رفض تعديل عضو على مشاركة منشورة */
      if (!(p.row >= 2)) return J({ error: 'bad request' });
      const x = await one(env, 'SELECT pend FROM "المشاركات" WHERE _rowid = ?', rowId_(p.row)), q = x && subJson_(x.pend);
      if (p.ok && q) { await run(env, "UPDATE \"المشاركات\" SET text = ?, pend = '' WHERE _rowid = ?", String(q.text).slice(0, 3000), rowId_(p.row)); if (Array.isArray(q.media)) await run(env, 'UPDATE "المشاركات" SET media = ? WHERE _rowid = ?', q.media.filter(k => MEDIA_KEY_.test(String(k))).slice(0, 4).join(','), rowId_(p.row)); }
      else await run(env, "UPDATE \"المشاركات\" SET pend = '' WHERE _rowid = ?", rowId_(p.row));
      return J({ ok: 1 });
    }
    case 'delRow':
      if (OKS.indexOf(p.sheet) < 0 || !(p.row >= 2)) return J({ error: 'bad request' });
    {
      const old = p.sheet === 'المشاركات' ? await one(env, 'SELECT * FROM "المشاركات" WHERE _rowid = ?', rowId_(p.row)) : null;
      await run(env, `DELETE FROM "${p.sheet}" WHERE _rowid = ?`, rowId_(p.row));
      if (old) await mediaGc_(env, mediaKeysIn_(old));   /* حذف صور/فيديو المشاركة (المرفقة والمعلّقة بالتعديل) تلقائياً */
      return J({ ok: 1 });
    }
    case 'comList':
      return J((await all(env, `SELECT * FROM "التعليقات" WHERE ref = ? ORDER BY _rowid`, String(p.ref))).map(x => {
        x = nz(x);
        return { id: x.id || 'o' + x.date, parent: x.parent || '', date: x.date, name: x.name, text: x.text, reply: x.reply || '', u: x.uid || '', av: x.avatar || '', st: x.status };
      }));
    case 'comDel': case 'comSet': case 'comReply': {
      const x = await one(env, `SELECT _rowid, ref FROM "التعليقات" WHERE ${cidExpr_} = ? ORDER BY _rowid LIMIT 1`, String(p.id));
      if (!x) return J({ error: 'التعليق غير موجود' });
      if (p.action === 'comDel') await run(env, 'DELETE FROM "التعليقات" WHERE _rowid = ?', x._rowid);
      else if (p.action === 'comSet') await run(env, 'UPDATE "التعليقات" SET status = ? WHERE _rowid = ?', p.status === 'معتمد' ? 'معتمد' : 'مرفوض', x._rowid);
      else await run(env, 'UPDATE "التعليقات" SET reply = ? WHERE _rowid = ?', String(p.text || '').slice(0, 500), x._rowid);
      await kdel(env, 'rx' + S_(x.ref));
      return J({ ok: 1 });
    }
  }
}

/* ============ حذف بيانات عضو (erase_: حذف كامل — غير مستخدمة حاليًا، استُبدلت بالإيقاف 30 يومًا ثم purge_) ============ */
const MSG_ = 'المراسلات';
async function erase_(env, uid) {
  const m = await mem_(env, uid); if (!m) return;
  await ensureReq_(env); await ensureMemCols_(env);
  const av0 = await one(env, 'SELECT avc FROM "الأعضاء" WHERE uid = ?', String(uid));
  const h = await uh_(uid), mail = String(m.email || '').toLowerCase(), refs = new Set();
  const note = rows => rows.forEach(r => refs.add(S_(r.ref)));
  note(await all(env, 'SELECT id AS ref FROM "التفاعلات" WHERE device = ?', h));
  note(await all(env, 'SELECT ref FROM "التعليقات" WHERE uid = ?', h));
  if (mail) for (const t of ['المشاركات', 'الاشتراكات']) note(await all(env, `SELECT ref FROM "${t}" WHERE lower(CAST(contact AS TEXT)) = ?`, mail));
  const D = (sql, ...b) => env.DB.prepare(sql).bind(...b);
  const st = [
    D('DELETE FROM "التعليقات" WHERE uid = ?', h),
    D('DELETE FROM "التفاعلات" WHERE device = ?', h),
    D(`DELETE FROM "${MSG_}" WHERE uid = ?`, String(uid)),
    D('DELETE FROM "رسائل الأعضاء" WHERE "from" = ? OR "to" = ?', h, h),
    D('DELETE FROM "تفعيل المراسلة" WHERE member = ?', h),
    D('DELETE FROM "حظر المراسلة" WHERE "by" = ? OR blocked = ?', h, h),
    D('DELETE FROM "متابعة المنشورات" WHERE h = ?', h),
    D('DELETE FROM "الأصدقاء" WHERE "from" = ? OR "to" = ?', h, h),
    D('DELETE FROM "طلبات المراسلة" WHERE "from" = ? OR "to" = ?', h, h)
  ];
  if (mail) for (const t of ['المشاركات', 'الاشتراكات']) st.push(D(`DELETE FROM "${t}" WHERE lower(CAST(contact AS TEXT)) = ?`, mail));
  /* العضو المحظور يبقى له المعرّف وحالة الحظر فقط */
  st.push(m.status === 'محظور' ? D(`UPDATE "الأعضاء" SET name = 'محذوف', email = '', avatar = '', avc = '', avp = '', bio = '', birth = '', fb = '', gl = '', role = 'member' WHERE uid = ?`, String(uid)) : D('DELETE FROM "الأعضاء" WHERE uid = ?', String(uid)));
  await env.DB.batch(st); /* ذرّي */
  const om = MEDIA_AV_.exec(S_(av0 && av0.avc)); if (om) { try { await mediaDel_(env, om[1]); } catch (e) {} }
  const v = await ver_(env), keys = ['rxall'];
  refs.forEach(id => keys.push('rx' + id, 'cm' + id + '@' + v));
  await kdel(env, ...keys);
  await bump_(env); await bumpA_(env);
}

/* ============ الأعضاء والموظفون (Code-4 11-admin-users) ============ */
async function membersH_(env, p, me) {
  switch (p.action) {
    case 'members': {
      await ensureCodes_(env); await ensureMemCols_(env); await purgeDue_(env);
      const cc = {}, rc = {};
      (await all(env, `SELECT uid, COUNT(*) AS n FROM "التعليقات" WHERE uid IS NOT NULL AND uid <> '' GROUP BY uid`)).forEach(r => { cc[r.uid] = r.n; });
      (await all(env, 'SELECT device, COUNT(*) AS n FROM "التفاعلات" GROUP BY device')).forEach(r => { rc[r.device] = r.n; });
      const list = [];
      for (const m of await all(env, 'SELECT * FROM "الأعضاء" ORDER BY _rowid DESC')) {
        const h = await uh_(m.uid), rsM = rsParse_(m.rs);
        list.push({ rs: rsM, uid: m.uid, code: S_(m.code), prov: S_(m.provider), name: S_(m.name), email: !has_(me, 'memail') ? '' : (S_(m.email) || S_(m.phone)), av: S_(m.avatar), role: m.role || 'member', st: (rsM.site && m.status !== 'محذوف') ? 'محظور' : (m.status || 'نشط'), da: S_(m.delat), created: S_(m.created), last: S_(m.last), n: cc[h] || 0, rx: rc[h] || 0 });
      }
      return J({ list });
    }
    case 'memInfo': {
      const m = await mem_(env, p.uid); if (!m) return J({ error: 'العضو غير موجود' });
      const h = await uh_(m.uid), T = {};
      (await all(env, 'SELECT id, title FROM "المقالات"')).forEach(r => { T[r.id] = r.title; });
      const cs = (await all(env, 'SELECT * FROM "التعليقات" WHERE uid = ? ORDER BY _rowid DESC', h)).map(x => ({ id: x.id == null ? '' : x.id, ref: S_(x.ref), title: T[x.ref] || '', date: S_(x.date), text: S_(x.text).slice(0, 300), st: S_(x.status) }));
      const rs = (await all(env, 'SELECT * FROM "التفاعلات" WHERE device = ? ORDER BY _rowid DESC', h)).map(r => ({ ref: r.id, title: T[r.id] || '', k: S_(r.reaction), date: S_(r.date) }));
      return J({ cn: cs.length, rn: rs.length, comments: cs.slice(0, 30), reactions: rs.slice(0, 30) });
    }
    case 'memBan': {
      const m = await mem_(env, p.uid); if (!m) return J({ error: 'العضو غير موجود' });
      if (m.role === 'owner' && me.role !== 'owner') return J({ error: 'لا يمكن حظر حساب المالك' });
      if (m.role !== 'member' && !TOP_(me.role)) return J({ error: 'لا يمكن حظر عضو من فريق الإدارة' });
      if (m.status === 'محذوف' && m.name === 'محذوف' && !m.delat) return J({ error: 'الحساب مُسح نهائيًا ولا يمكن استعادته' });
      await ensureMemCols_(env);
      await run(env, 'UPDATE "الأعضاء" SET status = ?, delat = ? WHERE uid = ?', p.ban ? 'محظور' : 'نشط', '', m.uid);
      if (!p.ban) await rsSet_(env, m.uid, { site: null });
      if (m.status === 'محذوف') { try { await kdel(env, 'adel_' + m.uid); } catch (e) {} await refreshNames_(env, m.uid); }
      return J({ ok: 1 });
    }
    case 'memRestrict': case 'memUnrestrict': {
      const k = String(p.kind || ''); if (!Object.hasOwn(RS_KINDS_, k)) return J({ error: 'bad request' });
      const m = await mem_(env, p.uid); if (!m) return J({ error: 'العضو غير موجود' });
      if (m.role === 'owner' || (m.role !== 'member' && !TOP_(me.role))) return J({ error: 'لا يمكن تقييد عضو من فريق الإدارة' });
      if (m.status === 'محذوف') return J({ error: 'الحساب موقوف أو محذوف' });
      await ensureMemCols_(env);
      if (p.action === 'memUnrestrict') {
        if (k === 'site') await run(env, `UPDATE "الأعضاء" SET status = 'نشط', delat = '' WHERE uid = ? AND status = 'محظور'`, m.uid);
        return J({ ok: 1, rs: await rsSet_(env, m.uid, { [k]: null }) });
      }
      const h = Math.max(0, Math.min(24 * 365, Math.floor(+p.hours || 0))), reason = String(p.reason || '').trim().slice(0, 200);
      if (k === 'site' && !h) { await run(env, 'UPDATE "الأعضاء" SET status = ?, delat = ? WHERE uid = ?', 'محظور', '', m.uid); return J({ ok: 1, rs: await rsSet_(env, m.uid, { site: null }) }); }
      return J({ ok: 1, rs: await rsSet_(env, m.uid, { [k]: { u: h ? new Date(Date.now() + h * 36e5).toISOString() : '', r: reason } }) });
    }
    case 'memRole': {
      const m = await mem_(env, p.uid); if (!m || ['member'].concat(STAFF_).indexOf(p.role) < 0) return J({ error: 'bad request' });
      if (m.role === 'owner') return J({ error: 'لا يمكن تغيير دور المالك' });
      if (me.role !== 'owner') {   /* المدير: لا يغيّر دوره ولا دور مدير مثله، ولا يمنح رتبة مدير */
        if (me.k === 'm_' + m.uid) return J({ error: 'لا يمكنك تغيير دورك أنت' });
        if (m.role === 'admin') return J({ error: 'لا يمكنك تغيير دور مدير مثلك' });
        if (p.role === 'admin') return J({ error: 'منح رتبة مدير للمالك فقط' });
      }
      await run(env, 'UPDATE "الأعضاء" SET role = ? WHERE uid = ?', p.role, m.uid);
      return J({ ok: 1 });
    }
    case 'memDel': {
      if (!TOP_(me.role)) return J({ error: 'الحذف للمالك والمدير فقط' });
      const m = await mem_(env, p.uid); if (!m) return J({ error: 'العضو غير موجود' });
      if (m.role === 'owner') return J({ error: 'لا يمكن حذف حساب المالك' });
      /* يُوقَف الحساب وتختفي بياناته من العرض العام فورًا، ويُمسح نهائيًا خلال 30 يومًا على الأكثر (cron). الحذف بقرار الإدارة لا يُلغى بتسجيل الدخول، وتبقى المشاركات والتعليقات والتفاعلات بدون اسمه */
      await ensureMemCols_(env);
      await run(env, 'UPDATE "الأعضاء" SET status = ?, delat = ? WHERE uid = ?', 'محذوف', new Date(Date.now() + GRACE_DAYS_ * 864e5).toISOString(), m.uid);
      await kset(env, 'adel_' + m.uid, '1', 0);
      await refreshNames_(env, m.uid);
      return J({ ok: 1 });
    }
  }
}

/* ============ صلاحيات الأدوار والصلاحيات الخاصة بالأشخاص (التعديل للمالك فقط، والمدير يقرأ فقط) ============ */
const ovKey_ = p => 'up_' + (p.kind === 'a' ? 'a_' + String(p.u || '').toLowerCase() : 'm_' + String(p.u || '')).slice(0, 90);
const pgf_ = a => (Array.isArray(a) ? a : []).filter(g => Object.hasOwn(PGRP_, g));
async function ovDeny_(env, p, me) {
  if (me.role === 'owner') return null;
  if (ovKey_(p) === 'up_' + me.k) return J({ error: 'لا يمكنك تعديل صلاحياتك أنت' });
  let role = '';
  if (p.kind === 'a') { const r = await one(env, 'SELECT role FROM "المستخدمين" WHERE lower(username) = ?', String(p.u || '').toLowerCase()); role = r ? r.role : ''; }
  else { const m = await mem_(env, p.u); role = m ? m.role : ''; }
  if (role === 'owner' || role === 'admin') return J({ error: 'لا يمكنك تعديل صلاحيات من هو في رتبتك أو أعلى' });
  return null;
}
async function permH_(env, p, me) {
  if (['permGet', 'permSave', 'ovGet', 'ovSave'].indexOf(p.action) < 0) return;
  if (!TOP_(me.role)) return J({ error: 'للمالك والمدير فقط' });
  /* المدير يعدّل صلاحيات الأدوار الأدنى منه وصلاحيات الأشخاص الأدنى فقط، لا نفسه ولا مديرًا مثله */
  if (p.action === 'ovGet' || p.action === 'ovSave') { const bad = await ovDeny_(env, p, me); if (bad) return bad; }
  switch (p.action) {
    case 'permGet': {
      let sv = {}; try { sv = JSON.parse(await kget(env, 'perm_cfg') || '{}') || {}; } catch (e) {}
      const o = {}; for (const r of Object.keys(PDEF_)) o[r] = Array.isArray(sv[r]) ? pgf_(sv[r]) : PDEF_[r];
      return J({ perm: o, def: PDEF_ });
    }
    case 'permSave': {
      const o = {}; for (const r of Object.keys(PDEF_)) o[r] = p.perm && Array.isArray(p.perm[r]) ? pgf_(p.perm[r]) : PDEF_[r];
      await kset(env, 'perm_cfg', JSON.stringify(o), 0);
      return J({ ok: 1 });
    }
    case 'ovGet': {
      let o = {}; try { o = JSON.parse(await kget(env, ovKey_(p)) || '{}') || {}; } catch (e) {}
      return J({ g: pgf_(o.g), d: pgf_(o.d) });
    }
    case 'ovSave': {
      const d = pgf_(p.d), g = pgf_(p.g).filter(x => d.indexOf(x) < 0);
      if (!g.length && !d.length) await kdel(env, ovKey_(p)); else await kset(env, ovKey_(p), JSON.stringify({ g, d }), 0);
      return J({ ok: 1 });
    }
  }
}

async function staffH_(env, p, me) {
  switch (p.action) {
    case 'saveUser': {
      const u = String(p.u || '').trim().toLowerCase();
      if (!/^[a-z0-9_.-]{3,30}$/.test(u) || u === 'admin' || !Object.hasOwn(ROLES, p.role)) return J({ error: 'اسم المستخدم (3 أحرف إنجليزية فأكثر) أو الدور غير صالح' });
      const active = p.active === 'لا' ? 'لا' : 'نعم', name = p.name || u;
      if (me.role !== 'owner') { if (p.role === 'owner' || p.role === 'admin') return J({ error: 'إنشاء حساب مالك أو مدير للمالك فقط' }); const t = await one(env, 'SELECT role FROM "المستخدمين" WHERE lower(username) = ?', u); if (t && (t.role === 'owner' || t.role === 'admin')) return J({ error: 'لا يمكن تعديل حساب المالك أو المدير' }); }
      if (p.pass) {
        if (String(p.pass).length < 8) return J({ error: 'كلمة السر 8 أحرف على الأقل' });
        const salt = crypto.randomUUID(), pw = salt + ':' + await hash_(salt, String(p.pass));
        const ex = await one(env, 'SELECT _rowid FROM "المستخدمين" WHERE lower(username) = ?', u);
        if (ex) await run(env, 'UPDATE "المستخدمين" SET password = ?, role = ?, active = ?, name = ? WHERE _rowid = ?', pw, p.role, active, name, ex._rowid);
        else await run(env, 'INSERT INTO "المستخدمين"(username, password, role, active, name) VALUES(?, ?, ?, ?, ?) ON CONFLICT(username) DO UPDATE SET password = excluded.password, role = excluded.role, active = excluded.active, name = excluded.name', u, pw, p.role, active, name);
        return J({ ok: 1 });
      }
      /* بلا كلمة سر جديدة: يبقى القديم، ولا يُنشأ مستخدم جديد */
      const r = await run(env, `UPDATE "المستخدمين" SET role = ?, active = ?, name = ? WHERE lower(username) = ? AND password IS NOT NULL AND password <> ''`, p.role, active, name, u);
      if (!(r.meta && r.meta.changes)) return J({ error: 'كلمة السر مطلوبة' });
      return J({ ok: 1 });
    }
    case 'delUser':
      if (me.role !== 'owner') { const t = await one(env, 'SELECT role FROM "المستخدمين" WHERE lower(username) = lower(?)', String(p.u)); if (t && (t.role === 'owner' || t.role === 'admin')) return J({ error: 'لا يمكن حذف حساب المالك أو المدير' }); }
      await run(env, 'DELETE FROM "المستخدمين" WHERE lower(username) = lower(?)', String(p.u));
      return J({ ok: 1 });
  }
}

/* ============ دخول الأعضاء: جوجل وفيسبوك (Code-3 05-members-auth) ============ */
/* رابط صفحة فيسبوك للعضو: معطّل مؤقتًا. للتفعيل لاحقًا اجعلها true (وتحتاج صلاحية user_link). */
const FB_LINK_ON_ = false;
class VErr extends Error {}
const pubMe_ = async (m, env) => {
  let acts = [];
  if (m.role !== 'member' && Object.hasOwn(ROLES, m.role)) {
    if (TOP_(m.role)) acts = ['*'];
    else { const ps = await perms_(env, { role: m.role, k: 'm_' + m.uid }); acts = ['getAll', 'ver']; for (const g of ps) for (const x of PGRP_[g]) if (acts.indexOf(x) < 0) acts.push(x); }
  }
  return { name: m.name, avatar: m.avatar, role: m.role, h: await uh_(m.uid), acts, rs: m.rs || {} };
};
async function vGoogle_(cred, cid) {
  let r; try { r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(cred || ''))); } catch (e) { throw new VErr('تعذر التحقق من حساب جوجل'); }
  if (r.status !== 200) throw new VErr('تعذر التحقق من حساب جوجل');
  let j; try { j = await r.json(); } catch (e) { throw new VErr('تعذر التحقق من حساب جوجل'); }
  if (j.aud !== cid || !/^(https:\/\/)?accounts\.google\.com$/.test(j.iss) || +j.exp * 1000 < Date.now()) throw new VErr('رمز الدخول غير صالح');
  return { id: j.sub, name: j.name || String(j.email || '').split('@')[0], email: j.email || '', avatar: j.picture || '', ev: j.email_verified === true || j.email_verified === 'true' };
}
async function vFb_(tok, aid) {
  const g = async p => { try { return await (await fetch('https://graph.facebook.com/' + GV_ + '/' + p + (p.indexOf('?') < 0 ? '?' : '&') + 'access_token=' + encodeURIComponent(String(tok || '')))).json(); } catch (e) { return {}; } };
  const a = await g('app'); if (!a || String(a.id) !== String(aid)) throw new VErr('رمز فيسبوك غير صالح');
  let j = FB_LINK_ON_ ? await g('me?fields=id,name,email,link,picture.width(120).height(120)') : null;
  if (!j || !j.id) j = await g('me?fields=id,name,email,picture.width(120).height(120)');
  if (!j || !j.id) throw new VErr('تعذر التحقق من حساب فيسبوك');
  return { id: j.id, name: j.name || '', email: j.email || '', ev: !!j.email, link: j.link || '', avatar: (j.picture && j.picture.data && j.picture.data.url) || '' };
}
/* دخول البريد وكلمة السر عبر Firebase Auth: نتحقق من رمز الدخول عند جوجل نفسه بمفتاح المشروع المضبوط من الإدارة */
async function vFire_(idToken, key, name, needVerify, A) {
  const bad = () => new VErr('تعذر التحقق من الحساب');
  let r; try { r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(String(key || '')), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: String(idToken || '') }) }); } catch (e) { throw bad(); }
  if (r.status !== 200) throw bad();
  let j; try { j = await r.json(); } catch (e) { throw bad(); }
  const x = j && j.users && j.users[0];
  if (!x || !x.localId || x.disabled) throw new VErr('رمز الدخول غير صالح');
  const em = String(x.email || ''), ph = !em && x.phoneNumber ? String(x.phoneNumber) : '';
  /* الإدارة تتحكم في كل طريقة: الهاتف يلزم تفعيله، والبريد قد يكون موقوفًا */
  if (ph ? (A || {}).phone !== 'نعم' : (A || {}).noEmail === 'نعم') throw new VErr('تسجيل الدخول بهذه الطريقة غير مفعّل');
  if (needVerify && !ph && !x.emailVerified) throw new VErr('unverified'); /* الإدارة تشترط تأكيد البريد */
  return { id: x.localId, name: x.displayName || String(name || '').trim().slice(0, 60) || (ph ? 'عضو ' + ph.slice(-4) : em.split('@')[0]), email: em, phone: ph, avatar: x.photoUrl || '', ev: !!x.emailVerified };
}
async function memLogin_(env, p, internal) {
  const g = p.action === 'authGoogle', fe = p.action === 'authFire', A = (await cfg_(env)).auth || {};
  let u;
  try { if (!(g ? A.google : fe ? A.fire : A.fb)) throw new VErr('تسجيل الدخول بهذه الطريقة غير مفعّل'); u = g ? await vGoogle_(p.cred, A.google) : fe ? await vFire_(p.idToken, A.fire, p.name, A.verify === 'نعم', A) : await vFb_(p.token, A.fb); }
  catch (e) { return J({ error: e instanceof VErr ? e.message : (g ? 'تعذر التحقق من حساب جوجل' : fe ? 'تعذر التحقق من الحساب' : 'تعذر التحقق من حساب فيسبوك') }); }
  /* الهاتف: الدخول بالرقم وكلمة السر فقط (phLogin). رمز SMS يُستعمل للتسجيل واستعادة كلمة السر فقط، وهما يستدعيان هذه الدالة داخلياً */
  if (fe && u.phone && !internal) return J({ error: 'سجّل الدخول برقم الهاتف وكلمة السر' });
  let uid = (g ? 'g_' : fe ? 'e_' : 'f_') + u.id; const fx = v => String(v || '').slice(0, 150), av = /^https:\/\//.test(u.avatar) ? u.avatar.slice(0, 500) : '', now = new Date().toISOString();
  /* إدراج أو تحديث بعبارة واحدة؛ المحظور لا يُحدَّث فيرجع changes = 0 */
  await ensureMemCols_(env);
  /* بريد أو هاتف رُبط لاحقًا بحساب قائم: يدخل إلى نفس الحساب بدل إنشاء حساب جديد */
  if (fe) { await ensureIdent_(env); const mp = await one(env, 'SELECT member FROM "الهويات" WHERE ext = ?', uid); if (mp && mp.member) uid = mp.member; }
  const restored = await restoreOnLogin_(env, uid);
  const fl = FB_LINK_ON_ && u.link ? cleanLink_(u.link, FB_HOSTS_) : '';
  const r = await run(env, `INSERT INTO "الأعضاء"(uid, provider, name, email, phone, avatar, avp, fb, role, status, created, last) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'member', 'نشط', ?, ?) ON CONFLICT(uid) DO UPDATE SET phone = CASE WHEN COALESCE(excluded.phone, '') <> '' THEN excluded.phone ELSE "الأعضاء".phone END, avp = COALESCE(NULLIF(excluded.avp, ''), "الأعضاء".avp), avatar = CASE WHEN COALESCE("الأعضاء".avc, '') <> '' THEN "الأعضاء".avatar ELSE COALESCE(NULLIF(excluded.avatar, ''), "الأعضاء".avatar) END, fb = CASE WHEN COALESCE(excluded.fb, '') <> '' THEN excluded.fb ELSE "الأعضاء".fb END, last = excluded.last WHERE "الأعضاء".status IS NOT 'محظور' AND "الأعضاء".status IS NOT 'محذوف'`, uid, g ? 'google' : fe ? (u.phone ? 'phone' : 'email') : 'facebook', fx(u.name) || 'عضو', fx(u.email), fx(u.phone), av, av, fl || '', now, now);
  if (!(r.meta && r.meta.changes)) { const dm = await mem_(env, uid); if (dm && dm.status === 'محذوف') return J({ error: 'هذا الحساب محذوف', off: 'deleted', at: await apTok_(env, uid) }); return J({ error: 'هذا الحساب محظور' }); }
  if (u.ev && u.email) { try { await run(env, `UPDATE "الأعضاء" SET emv = '1' WHERE uid = ? AND lower(COALESCE(email, '')) = ?`, uid, String(u.email).toLowerCase()); } catch (e) {} }
  const mq = await mem_(env, uid);
  if (mq && mq.rs && mq.rs.site) return J({ error: rsMsg_(mq, 'site') });
  return J(Object.assign({ token: await mkTok_(env, uid), me: await pubMe_(mq, env) }, restored ? { restored: 1 } : {}));
}
/* ============ الهاتف وكلمة السر ============
   تسجيل جديد: رمز SMS مرة واحدة (phReg) ثم كلمة السر تُحفظ مشفّرة (PBKDF2) في عمود pw.
   الدخول بعد ذلك: رقم الهاتف + كلمة السر بلا SMS (phLogin).
   نسيت كلمة السر: رمز SMS مرة أخرى لتعيين كلمة جديدة (phReset). */
const pbk_ = async (pass, salt, it) => hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: it, hash: 'SHA-256' }, await crypto.subtle.importKey('raw', enc.encode(String(pass)), 'PBKDF2', false, ['deriveBits']), 256));
async function pwMake_(pass) { const salt = crypto.getRandomValues(new Uint8Array(16)); return 'p1:' + hex(salt) + ':' + await pbk_(pass, salt, 100000); }
async function pwCheck_(stored, pass) {
  const a = String(stored || '').split(':'); if (a.length !== 3 || a[0] !== 'p1') return false;
  const salt = Uint8Array.from(a[1].match(/../g) || [], h => parseInt(h, 16));
  return safeEq(await pbk_(pass, salt, 100000), a[2]);
}
const pwOk_ = s => typeof s === 'string' && s.length >= 6 && s.length <= 100;
const phN_ = s => { s = String(s || '').trim(); return /^\+\d{8,15}$/.test(s) ? s : ''; };
async function phVerify_(env, p) {
  const A = (await cfg_(env)).auth || {};
  if (!A.fire) throw new VErr('الدخول بالهاتف غير مفعّل');
  const u = await vFire_(p.idToken, A.fire, p.name, false, A);
  if (!u.phone) throw new VErr('لم يتم تأكيد رقم الهاتف');
  return u;
}
async function phLogin_(env, p) {
  const A = (await cfg_(env)).auth || {};
  if (!A.fire || A.phone !== 'نعم') return J({ error: 'تسجيل الدخول بهذه الطريقة غير مفعّل' });
  const ph = phN_(p.phone), pass = typeof p.pass === 'string' ? p.pass : '';
  if (!ph || !pass) return J({ error: 'رقم الهاتف أو كلمة السر غير صحيحة' });
  const fk = 'pf_' + ph, fails = +(await kget(env, fk)) || 0;
  if (fails >= 8) return J({ error: 'محاولات كثيرة، حاول بعد 15 دقيقة' });
  const burn = async () => { const now = Date.now(); await run(env, `INSERT INTO kv(k, v, exp) VALUES(?, '1', ?) ON CONFLICT(k) DO UPDATE SET v = CASE WHEN kv.exp <> 0 AND kv.exp < ? THEN '1' ELSE CAST(kv.v AS INTEGER) + 1 END, exp = excluded.exp`, fk, now + 900000, now); return J({ error: 'رقم الهاتف أو كلمة السر غير صحيحة' }); };
  await ensureMemCols_(env);
  const rows = await all(env, 'SELECT uid, pw FROM "الأعضاء" WHERE phone = ? ORDER BY _rowid', ph), row = rows.find(r => r.pw);
  if (!row) {
    await pbk_(pass, new Uint8Array(16), 100000); /* زمن متقارب سواء وُجد الرقم أم لا */
    if (rows.length) return J({ error: 'هذا الحساب بلا كلمة سر بعد. اضغط «نسيت كلمة السر» لتعيينها برمز SMS' });
    return burn();
  }
  if (!await pwCheck_(row.pw, pass)) return burn();
  await kdel(env, fk);
  const restored = await restoreOnLogin_(env, row.uid), mq = await mem_(env, row.uid);
  if (!mq) return burn();
  if (mq.status === 'محذوف') return J({ error: 'هذا الحساب محذوف', off: 'deleted', at: await apTok_(env, row.uid) });
  if (mq.rs && mq.rs.site) return J({ error: rsMsg_(mq, 'site') });
  if (mq.status === 'محظور') return J({ error: 'هذا الحساب محظور' });
  await run(env, 'UPDATE "الأعضاء" SET last = ? WHERE uid = ?', new Date().toISOString(), String(row.uid));
  return J(Object.assign({ token: await mkTok_(env, row.uid), me: await pubMe_(mq, env) }, restored ? { restored: 1 } : {}));
}
async function phReg_(env, p) {
  if (!pwOk_(p.pass)) return J({ error: 'كلمة السر ضعيفة، استخدم 6 أحرف على الأقل' });
  const nm = String(p.name || '').trim().slice(0, 60);
  if (nm.length < 2) return J({ error: 'اكتب اسمك (حرفان على الأقل)' });
  let u; try { u = await phVerify_(env, { idToken: p.idToken, name: nm }); } catch (e) { return J({ error: e instanceof VErr ? e.message : 'تعذر التحقق من الحساب' }); }
  await ensureMemCols_(env);
  if ((await all(env, `SELECT pw FROM "الأعضاء" WHERE phone = ? AND status IS NOT 'محذوف'`, u.phone)).some(r => r.pw)) return J({ error: 'هذا الرقم مسجّل بالفعل، سجّل الدخول برقم الهاتف وكلمة السر' });
  const res = await memLogin_(env, { action: 'authFire', idToken: p.idToken, name: nm }, true);
  let j = null; try { j = await res.clone().json(); } catch (e) {}
  if (j && j.token) { const m = await memOf_(env, j.token); if (m) await run(env, 'UPDATE "الأعضاء" SET pw = ? WHERE uid = ?', await pwMake_(p.pass), String(m.uid)); }
  return res;
}
async function phReset_(env, p) {
  if (!pwOk_(p.pass)) return J({ error: 'كلمة السر ضعيفة، استخدم 6 أحرف على الأقل' });
  let u; try { u = await phVerify_(env, { idToken: p.idToken }); } catch (e) { return J({ error: e instanceof VErr ? e.message : 'تعذر التحقق من الحساب' }); }
  await ensureMemCols_(env); await ensureIdent_(env);
  const mp = await one(env, 'SELECT member FROM "الهويات" WHERE ext = ?', 'e_' + u.id);
  const r = mp && mp.member ? { uid: mp.member } : await one(env, `SELECT uid FROM "الأعضاء" WHERE (phone = ? OR uid = ?) AND status IS NOT 'محذوف' ORDER BY _rowid LIMIT 1`, u.phone, 'e_' + u.id);
  if (!r) return J({ error: 'لا يوجد حساب بهذا الرقم، أنشئ حساباً جديداً' });
  await run(env, 'UPDATE "الأعضاء" SET pw = ? WHERE uid = ?', await pwMake_(p.pass), String(r.uid));
  await kdel(env, 'pf_' + u.phone);
  return memLogin_(env, { action: 'authFire', idToken: p.idToken, name: '' }, true);
}
/* مشاركاتي: يعرضها العضو ويعدّلها. غير المنشورة (جديد/مرفوض) تُعدَّل مباشرة، وبعد القبول يُحفظ التعديل معلّقًا حتى توافق الإدارة */
const subSplit_ = t => { t = String(t || ''); const k = t.indexOf('\n\n'); return k > 0 && k <= 120 ? [t.slice(0, k), t.slice(k + 2)] : [t.slice(0, 60), t]; };
const subJson_ = v => { try { const q = JSON.parse(v || 'null'); return q && q.text ? q : null; } catch (e) { return null; } };
const subOpen_ = st => ['جديد', 'مرفوض', '', null, undefined].indexOf(st) >= 0;
async function mySubs_(env, p) {
  const m = await memOf_(env, p.token); if (!m || m.status === 'محظور') return J({ error: 'expired' });
  await ensurePostCol_(env);
  const rows = await all(env, 'SELECT ref, date, text, status, pend FROM "المشاركات" WHERE uid = ? ORDER BY _rowid DESC LIMIT 30', await uh_(m.uid));
  return J({ list: rows.map(r => ({ r: String(r.ref || ''), d: String(r.date || '').slice(0, 10), t: subSplit_(r.text)[0], s: String(r.status || 'جديد'), p: subJson_(r.pend) ? 1 : 0 })) });
}
async function mySub_(env, p) {
  const m = await memOf_(env, p.token); if (!m || m.status === 'محظور') return J({ error: 'expired' });
  await ensurePostCol_(env);
  const x = await one(env, 'SELECT date, text, status, media, pend FROM "المشاركات" WHERE ref = ? AND uid = ? ORDER BY _rowid LIMIT 1', String(p.ref || '').slice(0, 40), await uh_(m.uid));
  if (!x) return J({ error: 'المشاركة غير موجودة' });
  const [t, b] = subSplit_(x.text), q = subJson_(x.pend), pd = q ? subSplit_(q.text) : null;
  return J({ d: String(x.date || '').slice(0, 10), t, b, s: String(x.status || 'جديد'), direct: subOpen_(x.status), media: String(x.media || '').split(',').filter(k => /^[0-9a-f-]{36}\.(jpg|mp4|webm)$/.test(k)), pend: pd ? { t: pd[0], b: pd[1], media: Array.isArray(q.media) ? q.media.filter(k => MEDIA_KEY_.test(String(k))) : null } : null });
}
async function editSub_(env, p) {
  const m = await memOf_(env, p.token); if (!m || m.status === 'محظور') return J({ error: 'expired' });
  await ensurePostCol_(env);
  const x = await one(env, 'SELECT _rowid, status, media, pend FROM "المشاركات" WHERE ref = ? AND uid = ? ORDER BY _rowid LIMIT 1', String(p.ref || '').slice(0, 40), await uh_(m.uid));
  if (!x) return J({ error: 'المشاركة غير موجودة' });
  const q0 = subJson_(x.pend), allowed = String(x.media || '').split(',').concat(q0 && Array.isArray(q0.media) ? q0.media : []).filter(k => MEDIA_KEY_.test(k));
  const keep = (Array.isArray(p.keep) ? p.keep : []).map(k => String(k || '').split('/').pop()).filter((k, i, z) => allowed.indexOf(k) >= 0 && z.indexOf(k) === i);
  const ad = await mediaKeys_(env, p.add, 'mediaPosts', 4); if (ad.err) return J({ error: ad.err });
  const media = keep.concat(ad.list.filter(k => keep.indexOf(k) < 0)); if (media.length > 4) return J({ error: 'الحد الأقصى 4 ملفات' });
  const ttl = String(p.title || '').replace(/\s+/g, ' ').trim().slice(0, 120), body = String(p.text || '').trim().slice(0, 2800);
  if (!ttl || !body) return J({ error: 'يرجى استكمال الحقول المطلوبة' });
  const text = ttl + '\n\n' + body;
  if (subOpen_(x.status)) { await run(env, "UPDATE \"المشاركات\" SET text = ?, media = ?, status = 'جديد', pend = '' WHERE _rowid = ?", text, media.join(','), x._rowid); await bump_(env); return J({ ok: 1, mode: 'direct' }); }
  await run(env, 'UPDATE "المشاركات" SET pend = ? WHERE _rowid = ?', JSON.stringify({ text, media, ts: new Date().toISOString() }), x._rowid);
  await bump_(env); return J({ ok: 1, mode: 'pending' });
}
async function delMine_(env, p) {
  const m = await actor_(env, p.token); if (!m) return J({ error: 'expired' });
  const x = await one(env, 'SELECT _rowid, ref FROM "التعليقات" WHERE id = ? AND uid = ?', String(p.id), await uh_(m.uid));
  if (!x) return J({ error: 'التعليق غير موجود' });
  await run(env, 'DELETE FROM "التعليقات" WHERE _rowid = ?', x._rowid); await kdel(env, 'rx' + S_(x.ref)); await bump_(env);
  return J({ ok: 1 });
}

/* ---- حدّ المعدّل بلا قفل: حجز ذرّي في kv (ينجح فقط إذا لا يوجد مفتاح حيّ) ---- */
async function claim_(env, k, ttlSec) {
  const now = Date.now();
  const r = await run(env, `INSERT INTO kv(k, v, exp) VALUES(?, '1', ?) ON CONFLICT(k) DO UPDATE SET v = '1', exp = excluded.exp WHERE kv.exp <> 0 AND kv.exp < ?`, k, now + ttlSec * 1000, now);
  return !!(r.meta && r.meta.changes);
}

/* ============ بيانات الملف الشخصي الإضافية ============ */
/* أعمدة جديدة في الأعضاء: bio نبذة، birth تاريخ الميلاد (YYYY-MM-DD)، fb رابط فيسبوك، gl رابط جوجل، priv الخصوصية (JSON)،
   avc صورة رفعها العضو (فارغة = يستعمل صورة حسابه)، avp صورة حسابه الأصلية من جوجل/فيسبوك. تُضاف تلقائيًّا مرة واحدة. */
let memCols_ = false;
async function ensureMemCols_(env) {
  if (memCols_) return;
  const cols = (await all(env, 'PRAGMA table_info("الأعضاء")')).map(r => r.name);
  for (const c of ['bio', 'birth', 'fb', 'gl', 'priv', 'avc', 'avp', 'phone', 'emv', 'delat', 'rs', 'pw']) if (cols.indexOf(c) < 0) { try { await run(env, 'ALTER TABLE "الأعضاء" ADD COLUMN ' + c); } catch (e) {} }
  memCols_ = true;
}
/* الهويات المربوطة: بريد أو هاتف أُضيف (بعد التأكيد) لحساب قائم، فيدخل به العضو إلى نفس الحساب.
   ext = معرّف دخول فايرباس (e_<localId>) ، member = uid الحساب الأصلي ، kind = email | phone */
let identOk_ = false;
async function ensureIdent_(env) {
  if (identOk_) return;
  await run(env, 'CREATE TABLE IF NOT EXISTS "الهويات" (ext TEXT PRIMARY KEY, member TEXT NOT NULL, kind TEXT, date TEXT)');
  try { await run(env, 'CREATE INDEX IF NOT EXISTS idx_ident_member ON "الهويات"(member)'); } catch (e) {}
  identOk_ = true;
}
/* من يرى كل حقل: me = صاحب الملف فقط، friends = أصدقاؤه، all = كل أعضاء المجلة */
const PRIV_DEF_ = { bio: 'all', email: 'me', birth: 'me', age: 'friends', fb: 'friends', gl: 'friends', last: 'friends' };
const PRIV_LV_ = ['me', 'friends', 'all'];
const privOf_ = v => { let o = {}; try { o = JSON.parse(v || '{}') || {}; } catch (e) {} const r = {}; Object.keys(PRIV_DEF_).forEach(k => { r[k] = PRIV_LV_.indexOf(o[k]) >= 0 ? o[k] : PRIV_DEF_[k]; }); return r; };
const canSee_ = (lv, self, friend) => !!(self || lv === 'all' || (lv === 'friends' && friend));
const ageOf_ = b => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(S_(b)); if (!m) return null;
  const n = new Date(); let a = n.getUTCFullYear() - +m[1], mo = n.getUTCMonth() + 1;
  if (mo < +m[2] || (mo === +m[2] && n.getUTCDate() < +m[3])) a--;
  return a;
};
const FB_HOSTS_ = /(^|\.)(facebook\.com|fb\.com|fb\.me)$/, GL_HOSTS_ = /(^|\.)(google\.com|g\.co|goo\.gl|share\.google)$/;
/* رابط مسموح من نطاقات محددة فقط: '' = فارغ، null = غير صالح */
function cleanLink_(v, re) {
  v = String(v || '').trim(); if (!v) return '';
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  let u; try { u = new URL(v); } catch (e) { return null; }
  if (!re.test(u.hostname.toLowerCase()) || u.username || u.password) return null;
  u.protocol = 'https:'; u.hash = '';
  const t = u.toString(); return t.length > 200 ? null : t;
}
const MEDIA_AV_ = /\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg)$/;
/* حفظ بيانات العضو: يقبل حقولاً جزئية (الحقل الغائب يبقى كما هو) */
async function saveProfile_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور' });
  await ensureMemCols_(env);
  const x = await one(env, 'SELECT * FROM "الأعضاء" WHERE uid = ?', String(m.uid)); if (!x) return J({ error: 'expired' });
  const has = k => p[k] !== undefined && p[k] !== null;
  const name = m.name;   /* الاسم مقفل: لا يتغير من تعديل الملف الشخصي */
  const bio = has('bio') ? String(p.bio).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, 200) : S_(x.bio);
  let birth = has('birth') ? String(p.birth).trim() : S_(x.birth);
  if (birth) {
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth), d = mm && new Date(Date.UTC(+mm[1], +mm[2] - 1, +mm[3]));
    const ok = d && d.getUTCFullYear() === +mm[1] && d.getUTCMonth() === +mm[2] - 1 && d.getUTCDate() === +mm[3], age = ok ? ageOf_(birth) : -1;
    if (!ok || age < 13 || age > 110) return J({ error: 'تاريخ الميلاد غير صحيح' });
  }
  const fb = S_(x.fb), gl = S_(x.gl);   /* رابط فيسبوك يُضاف تلقائياً عند الدخول، ولا يُعدَّل من هنا */
  const cur = privOf_(x.priv), pr = {}, inP = p.priv && typeof p.priv === 'object' ? p.priv : {};
  Object.keys(PRIV_DEF_).forEach(k => { pr[k] = PRIV_LV_.indexOf(inP[k]) >= 0 ? inP[k] : cur[k]; });
  if (!await claim_(env, 'pf_' + m.uid, 3)) return J({ error: 'انتظر ثواني قبل الحفظ مرة أخرى' });
  await run(env, 'UPDATE "الأعضاء" SET name = ?, bio = ?, birth = ?, fb = ?, gl = ?, priv = ? WHERE uid = ?', name, bio, birth, fb, gl, JSON.stringify(pr), String(m.uid));
  if (name !== m.name) { await run(env, 'UPDATE "التعليقات" SET name = ? WHERE uid = ?', name, await uh_(m.uid)); await bump_(env); }
  return J({ ok: 1, me: await pubMe_(await mem_(env, m.uid), env) });
}
/* تغيير الصورة الشخصية: key = مفتاح صورة JPEG مرفوعة عبر /upload?for=avatar، أو reset = العودة لصورة الحساب */
async function setAvatar_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور' });
  await ensureMemCols_(env); await ensureMedia_(env);
  const x = await one(env, 'SELECT avatar, avp, avc FROM "الأعضاء" WHERE uid = ?', String(m.uid)); if (!x) return J({ error: 'expired' });
  let url = '', avc = '', k = '';
  if (p.reset) url = S_(x.avp);
  else {
    k = String(p.key || '').split('?')[0].split('/').pop();
    if (!MEDIA_KEY_.test(k) || !/\.jpg$/.test(k)) return J({ error: 'ملف غير صالح' });
    if (!await mediaHas_(env, k)) return J({ error: 'تعذّر العثور على الصورة المرفوعة، أعد المحاولة' });
    url = avc = p.__origin + '/media/' + k;
  }
  const avp = S_(x.avp) || (S_(x.avc) ? '' : S_(x.avatar));
  await run(env, 'UPDATE "الأعضاء" SET avatar = ?, avc = ?, avp = ? WHERE uid = ?', url, avc, avp, String(m.uid));
  const old = MEDIA_AV_.exec(S_(x.avc)); if (old && old[1] !== k) { try { await mediaDel_(env, old[1]); } catch (e) {} }
  await run(env, 'UPDATE "التعليقات" SET avatar = ? WHERE uid = ?', url, await uh_(m.uid)); await bump_(env);
  return J({ ok: 1, me: await pubMe_(await mem_(env, m.uid), env) });
}

/* ============ إضافة بريد أو هاتف إلى حساب قائم (بعد التأكيد عند فايرباس) ============ */
/* العضو يؤكّد بريده (رابط يصله) أو هاتفه (رمز SMS) عند فايرباس من المتصفح، ثم يرسل idToken هنا.
   الخادم يتحقق من الرمز بنفسه عند جوجل ولا يقبل بريدًا غير مؤكَّد، ثم يربط الهوية بالحساب. */
async function fireUser_(env, idToken) {
  const A = (await cfg_(env)).auth || {};
  if (!A.fire) throw new VErr('الدخول بالبريد أو الهاتف غير مفعّل');
  const bad = () => new VErr('تعذر التحقق من الحساب');
  let r; try { r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(String(A.fire)), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: String(idToken || '') }) }); } catch (e) { throw bad(); }
  if (r.status !== 200) throw bad();
  let j; try { j = await r.json(); } catch (e) { throw bad(); }
  const x = j && j.users && j.users[0];
  if (!x || !x.localId || x.disabled) throw new VErr('رمز التأكيد غير صالح، أعد المحاولة');
  return { x, A };
}
async function linkEmail_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور' });
  let f; try { f = await fireUser_(env, p.idToken); } catch (e) { return J({ error: e instanceof VErr ? e.message : 'تعذر التحقق من الحساب' }); }
  const { x, A } = f, em = String(x.email || '').trim().toLowerCase();
  if (A.noEmail === 'نعم') return J({ error: 'إضافة البريد غير مفعّلة' });
  if (!em || !x.emailVerified) return J({ error: 'لم يُؤكَّد البريد بعد. افتح رابط التأكيد الذي وصلك ثم أعد المحاولة' });
  if (!await claim_(env, 'le_' + m.uid, 3)) return J({ error: 'انتظر ثواني ثم أعد المحاولة' });
  await ensureMemCols_(env); await ensureIdent_(env);
  const ext = 'e_' + x.localId;
  const own = await one(env, 'SELECT member FROM "الهويات" WHERE ext = ?', ext);
  if (own && own.member !== m.uid) return J({ error: 'هذا البريد مرتبط بحساب آخر' });
  const dup = await one(env, `SELECT uid FROM "الأعضاء" WHERE uid <> ? AND status IS NOT 'محذوف' AND (lower(COALESCE(email, '')) = ? OR uid = ?)`, String(m.uid), em, ext);
  if (dup) return J({ error: 'هذا البريد مرتبط بحساب آخر' });
  await run(env, 'UPDATE "الأعضاء" SET email = ?, emv = ? WHERE uid = ?', em, '1', String(m.uid));
  if (ext !== m.uid) await run(env, 'INSERT INTO "الهويات"(ext, member, kind, date) VALUES(?, ?, ?, ?) ON CONFLICT(ext) DO UPDATE SET kind = excluded.kind', ext, String(m.uid), 'email', new Date().toISOString());
  return J({ ok: 1, email: em });
}
async function linkPhone_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور' });
  let f; try { f = await fireUser_(env, p.idToken); } catch (e) { return J({ error: e instanceof VErr ? e.message : 'تعذر التحقق من الحساب' }); }
  const { x, A } = f, ph = String(x.phoneNumber || '');
  if (A.phone !== 'نعم') return J({ error: 'إضافة رقم الهاتف غير مفعّلة' });
  if (!/^\+\d{8,15}$/.test(ph)) return J({ error: 'لم يتم تأكيد رقم الهاتف' });
  if (!await claim_(env, 'lp_' + m.uid, 3)) return J({ error: 'انتظر ثواني ثم أعد المحاولة' });
  await ensureMemCols_(env); await ensureIdent_(env);
  const ext = 'e_' + x.localId;
  const own = await one(env, 'SELECT member FROM "الهويات" WHERE ext = ?', ext);
  if (own && own.member !== m.uid) return J({ error: 'هذا الرقم مرتبط بحساب آخر' });
  const dup = await one(env, `SELECT uid FROM "الأعضاء" WHERE uid <> ? AND status IS NOT 'محذوف' AND (phone = ? OR uid = ?)`, String(m.uid), ph, ext);
  if (dup) return J({ error: 'هذا الرقم مرتبط بحساب آخر' });
  await run(env, 'UPDATE "الأعضاء" SET phone = ? WHERE uid = ?', ph, String(m.uid));
  if (ext !== m.uid) await run(env, 'INSERT INTO "الهويات"(ext, member, kind, date) VALUES(?, ?, ?, ?) ON CONFLICT(ext) DO UPDATE SET kind = excluded.kind', ext, String(m.uid), 'phone', new Date().toISOString());
  return J({ ok: 1, phone: ph });
}

/* ============ الملف الشخصي والحذف (Code-5 12-profile) ============ */
async function profile_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  await ensureCodes_(env); await ensureMemCols_(env);
  await ensureIdent_(env);
  const h = await uh_(m.uid), x = await one(env, 'SELECT * FROM "الأعضاء" WHERE uid = ?', String(m.uid)), T = {}, k = {};
  const idn = await all(env, 'SELECT kind FROM "الهويات" WHERE member = ?', String(m.uid));
  (await all(env, 'SELECT id, title FROM "المقالات"')).forEach(r => { T[r.id] = r.title; });
  const cs = await all(env, 'SELECT * FROM "التعليقات" WHERE uid = ? ORDER BY _rowid', h), rs = await all(env, 'SELECT * FROM "التفاعلات" WHERE device = ? ORDER BY _rowid', h);
  rs.forEach(r => { k[r.reaction] = (k[r.reaction] || 0) + 1; });
  return J({ p: { code: S_(x.code), name: m.name, email: m.email, avatar: m.avatar, provider: S_(x.provider), created: S_(x.created), last: S_(x.last),
    bio: S_(x.bio), birth: S_(x.birth), age: ageOf_(x.birth), priv: privOf_(x.priv), hasAv: !!S_(x.avc),
    phone: S_(x.phone), emv: !!m.email && (S_(x.emv) === '1' || S_(x.provider) === 'google' || S_(x.provider) === 'facebook'), hasPw: (S_(x.provider) === 'email' && !!m.email) || idn.some(r => r.kind === 'email'),
    ...(STAFF_.indexOf(m.role) >= 0 ? { cn: cs.length, ok: cs.filter(r => r.status === 'معتمد').length, rn: rs.length, kinds: k } : {}),
    comments: cs.slice(-20).reverse().map(r => ({ ref: S_(r.ref), title: T[r.ref] || '', date: S_(r.date), text: S_(r.text).slice(0, 300), st: S_(r.status) })) } });
}
async function eraseMe_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (p.confirm !== 'حذف') return J({ error: 'اكتب كلمة حذف للتأكيد' });
  if (m.role === 'owner') return J({ error: 'لا يمكن حذف حساب المالك من هنا' });
  /* إيقاف الحساب فورًا (تختفي بياناته من العرض العام) ثم مسحه نهائيًا خلال 30 يومًا على الأكثر. المشاركات والتفاعلات والرسائل تبقى بدون اسمه */
  await ensureMemCols_(env);
  const due = new Date(Date.now() + GRACE_DAYS_ * 864e5).toISOString();
  await run(env, 'UPDATE "الأعضاء" SET status = ?, delat = ? WHERE uid = ?', 'محذوف', due, m.uid);
  await refreshNames_(env, m.uid);
  return J({ ok: 1, due });
}
/* تحديث الأسماء المخبّأة بعد تغيّر حالة العضو (تعليقات منشورة) */
async function refreshNames_(env, uid) {
  const h = await uh_(uid), v = await ver_(env), ks = [];
  (await all(env, 'SELECT ref FROM "التعليقات" WHERE uid = ?', h)).forEach(r => ks.push('cm' + S_(r.ref) + '@' + v));
  if (ks.length) await kdel(env, ...ks);
  await bump_(env); await bumpA_(env);
}
/* المسح النهائي بعد انتهاء المهلة: تُمسح بيانات الحساب الشخصية فقط.
   تبقى المشاركات والتعليقات والتفاعلات ورسائل الأعضاء (بلا اسم)، وتُحذف إعدادات المحادثات والأصدقاء من جهته هو */
async function purge_(env, uid) {
  const x = await one(env, 'SELECT * FROM "الأعضاء" WHERE uid = ?', String(uid)); if (!x || x.status !== 'محذوف') return;
  await ensureMemCols_(env); await ensurePostCol_(env); await ensureCs_(env); await ensureIdent_(env);
  const h = await uh_(uid), D = (sql, ...b) => env.DB.prepare(sql).bind(...b);
  const ids = [String(x.email || '').toLowerCase(), String(x.phone || '').toLowerCase(), String(uid).toLowerCase()].filter(Boolean);
  const st = [
    D('UPDATE "التعليقات" SET name = ?, avatar = ?, contact = ? WHERE uid = ?', 'محذوف', '', '', h),
    D('UPDATE "المشاركات" SET name = ?, contact = ? WHERE uid = ?', 'محذوف', '', h),
    D(`UPDATE "المشاركات" SET name = ?, contact = ? WHERE lower(CAST(contact AS TEXT)) IN (${ids.map(() => '?').join(',')})`, 'محذوف', '', ...ids),
    D('DELETE FROM "الأصدقاء" WHERE "from" = ? OR "to" = ?', h, h),
    D('DELETE FROM "متابعة المنشورات" WHERE h = ?', h),
    D('DELETE FROM "تفعيل المراسلة" WHERE member = ?', h),
    D('DELETE FROM "حظر المراسلة" WHERE "by" = ?', h),
    D('DELETE FROM "إعدادات المحادثات" WHERE me = ?', h),
    D('DELETE FROM "الهويات" WHERE member = ?', String(uid)),
    D(`UPDATE "الأعضاء" SET name = 'محذوف', email = '', phone = '', emv = '', avatar = '', avc = '', avp = '', bio = '', birth = '', fb = '', gl = '', priv = '', role = 'member', delat = '', pw = '' WHERE uid = ?`, String(uid))
  ];
  await env.DB.batch(st); /* ذرّي */
  try { await kdel(env, 'adel_' + uid); } catch (e) {}
  const om = MEDIA_AV_.exec(S_(x.avc)); if (om) { try { await mediaDel_(env, om[1]); } catch (e) {} }
  await refreshNames_(env, uid);
}
/* دخول عضو حذف حسابه بنفسه خلال مهلة الـ30 يومًا = استرجاع الحساب تلقائيًا.
   لا ينطبق على حذف الإدارة (بلا موعد) ولا على المحظور ولا بعد انتهاء المهلة */
export async function restoreOnLogin_(env, uid) {
  const m = await mem_(env, uid);
  if (!m || m.status !== 'محذوف' || !m.delat) return false;
  if (await kget(env, 'adel_' + uid)) return false;   /* حذف بقرار الإدارة: لا استرجاع تلقائي */
  if (!(Date.parse(m.delat) > Date.now())) { await purgeDue_(env); return false; } /* انتهت المهلة: يُمسح ولا يُسترجع */
  const r = await run(env, `UPDATE "الأعضاء" SET status = 'نشط', delat = '' WHERE uid = ? AND status = 'محذوف' AND delat = ?`, String(uid), m.delat);
  if (!(r.meta && r.meta.changes)) return false;
  await refreshNames_(env, uid);
  return true;
}
/* يُستدعى من cron كل 10 دقائق ومن قائمة الأعضاء */
export async function purgeDue_(env) {
  await ensureMemCols_(env);
  const rows = await all(env, `SELECT uid FROM "الأعضاء" WHERE status = 'محذوف' AND delat IS NOT NULL AND delat <> '' AND delat <= ? LIMIT 20`, new Date().toISOString());
  for (const r of rows) { try { await purge_(env, r.uid); } catch (e) { console.error('purge', e && (e.stack || e)); } }
  return rows.length;
}

/* ============ مراسلة الإدارة (Code-5 13-messages) ============ */
const clean_ = v => String(v || '').trim().slice(0, 1000);
const addMsg_ = (env, uid, from, text, staff) => run(env, 'INSERT INTO "المراسلات"(id, uid, "from", text, date, seen, staff) VALUES(?, ?, ?, ?, ?, ?, ?)', crypto.randomUUID(), S_(uid), from, text, new Date().toISOString(), '', staff || '');
/* يعرض محادثة عضو ويعلّم رسائل الطرف الآخر كمقروءة (الرد يعكس الحالة قبل التعليم، كما في الأصل) */
async function thread_(env, uid, other) {
  const rows = await all(env, 'SELECT * FROM "المراسلات" WHERE uid = ? ORDER BY _rowid', S_(uid));
  const out = rows.map(x => ({ from: S_(x.from), text: S_(x.text), date: S_(x.date), seen: !!x.seen }));
  if (rows.some(x => x.from === other && !x.seen)) await run(env, `UPDATE "المراسلات" SET seen = 'نعم' WHERE uid = ? AND "from" = ? AND (seen IS NULL OR seen = '')`, S_(uid), other);
  return out.slice(-100);
}
async function myMsgs_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  /* peek: يعرض دون تعليم رسائل الإدارة كمقروءة (للمعاينة وعدّاد الجديد) */
  return J({ list: await thread_(env, m.uid, p.peek ? '' : 'admin') });
}
/* حساب حذفته الإدارة: عند محاولة الدخول يأخذ تذكرة قصيرة (ساعتان) تسمح فقط بمراسلة الإدارة وقراءة ردها.
   توقيعها مختلف عن جلسة الدخول فلا تصلح كجلسة، وتتوقف تلقائيًا إذا استُعيد الحساب. */
async function apTok_(env, uid) { const b = b64ws(enc.encode(JSON.stringify({ u: uid, e: Date.now() + 2 * 36e5 }))); return 'x.' + b + '.' + await sig_(env, 'x' + b); }
async function apOf_(env, t) {
  const a = String(t || '').split('.');
  if (a.length !== 3 || a[0] !== 'x' || !safeEq(await sig_(env, 'x' + a[1]), a[2])) return null;
  try { const o = JSON.parse(dec.decode(unb64ws(a[1]))); return o.e > Date.now() ? await mem_(env, o.u) : null; } catch (e) { return null; }
}
async function appeal_(env, p) {
  const m = await apOf_(env, p.at);
  if (!m) return J({ error: 'انتهت صلاحية الصفحة. حاول تسجيل الدخول مرة أخرى لمراسلة الإدارة', exp: 1 });
  if (m.status !== 'محذوف') return J({ error: 'تمت استعادة حسابك، يمكنك تسجيل الدخول الآن', back: 1 });
  if (p.op === 'send') {
    const t = clean_(p.text); if (!t) return J({ error: 'اكتب رسالتك أولاً' });
    if (!await claim_(env, 'msg_' + m.uid, 20)) return J({ error: 'انتظر قليلاً قبل إرسال رسالة أخرى' });
    await addMsg_(env, m.uid, 'member', '🔒 [من حساب محذوف] ' + t); await bumpA_(env);
  }
  return J({ ok: 1, list: await thread_(env, m.uid, 'admin') });
}
async function sendMsg_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور من المراسلة' });
  { const e = rsErr_(m, 'adm'); if (e) return e; }
  const t = clean_(p.text); if (!t) return J({ error: 'اكتب رسالتك أولاً' });
  if (!await claim_(env, 'msg_' + m.uid, 20)) return J({ error: 'انتظر قليلاً قبل إرسال رسالة أخرى' });
  await addMsg_(env, m.uid, 'member', t); await bumpA_(env);
  return J({ ok: 1 });
}
async function msgH_(env, p, me) {
  switch (p.action) {
    case 'msgThreads': {
      const who = {}, T = {}, A = {};
      (await all(env, 'SELECT uid, name, last, status FROM "الأعضاء"')).forEach(r => { who[r.uid] = r.status === 'محذوف' ? dn_(r.name) : r.name; A[r.uid] = S_(r.last); });
      (await all(env, 'SELECT * FROM "المراسلات" ORDER BY _rowid')).forEach(x => {
        const u = x.uid, t = T[u] || (T[u] = { uid: u, name: who[u] || 'عضو', unread: 0, at: A[u] || '' });
        t.last = S_(x.text).slice(0, 80); t.date = S_(x.date);
        if (x.from === 'member' && !x.seen) t.unread++;
      });
      return J({ list: Object.values(T).sort((a, b) => b.unread - a.unread || String(b.date).localeCompare(String(a.date))) });
    }
    case 'msgThread': { const mm = await one(env, 'SELECT last FROM "الأعضاء" WHERE uid = ?', String(p.uid)); return J({ list: await thread_(env, String(p.uid), 'member'), at: mm ? S_(mm.last) : '' }); }
    case 'msgReply': {
      const t = clean_(p.text); if (!t) return J({ error: 'اكتب الرد أولاً' });
      if (!await mem_(env, p.uid)) return J({ error: 'العضو غير موجود' });
      await addMsg_(env, p.uid, 'admin', t, me.u);
      return J({ ok: 1 });
    }
  }
}

/* ============ مراسلات الأعضاء (Code-5 14-chats) ============ */
/* طلبات المراسلة بين غير الأصدقاء: pending = بانتظار الموافقة، ok = موافَق، no = مرفوض. تُنشأ تلقائياً عند أول استخدام. */
let reqReady_ = false;
/* ============ الوسائط: صور وفيديو في المراسلة ومشاركات الأعضاء (تخزين D1 فقط، بلا R2) ============ */
/* الإيقاف من لوحة التحكم: cfg.mediaChat (الرسائل) و cfg.mediaPosts (المشاركات) — الافتراضي مفعّل، والقيمة 0 توقفه */
const MEDIA_ON_ = (c, k) => { const v = c && c[k]; return v === undefined || (+v !== 0 && v !== ''); };
const MEDIA_KEY_ = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|mp4|webm)$/;
/* وجود ملف مرفوع وحذفه: R2 إن وُجد الربط MEDIA، مع الرجوع لـD1 للملفات القديمة */
const mediaHas_ = async (env, k) => {
  if (env.MEDIA) { try { if (await env.MEDIA.head(k)) return true; } catch (e) {} }
  return !!(/\.jpg$/.test(k) ? await one(env, 'SELECT 1 AS x FROM media WHERE k = ?', k) : await one(env, 'SELECT 1 AS x FROM media_v WHERE k = ? AND n = 0', k));
};
const mediaDel_ = async (env, k) => {
  if (env.MEDIA) { try { await env.MEDIA.delete(k); } catch (e) {} }
  try { await run(env, /\.jpg$/.test(k) ? 'DELETE FROM media WHERE k = ?' : 'DELETE FROM media_v WHERE k = ?', k); } catch (e) {}
};
const IMG_MAX_ = 1400000;            /* بايت بعد الفك: صف D1 حده 2MB */
const VID_MAX_ = 4 * 1024 * 1024;    /* الفيديو يُقسَّم إلى أجزاء في media_v */
const VCH_CHARS_ = 699048;           /* طول جزء base64 (= 524286 بايت) — يجب أن يطابق VCH في media.js */
const mdLbl_ = k => /\.jpg(,|$)/.test(String(k)) ? '📷 صورة' : '🎬 فيديو';
let mediaReady_ = false;
async function ensureMedia_(env) {
  if (mediaReady_) return;
  await run(env, 'CREATE TABLE IF NOT EXISTS media (k TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT)');
  await run(env, 'CREATE TABLE IF NOT EXISTS media_v (k TEXT NOT NULL, n INTEGER NOT NULL, size INTEGER, data TEXT NOT NULL, created TEXT, PRIMARY KEY(k, n))');
  mediaReady_ = true;
}
let postCol_ = false;
async function ensurePostCol_(env) {
  if (postCol_) return;
  const cols = (await all(env, 'PRAGMA table_info("المشاركات")')).map(r => r.name);
  if (cols.indexOf('media') < 0) { try { await run(env, 'ALTER TABLE "المشاركات" ADD COLUMN media'); } catch (e) {} }
  if (cols.indexOf('uid') < 0) { try { await run(env, 'ALTER TABLE "المشاركات" ADD COLUMN uid'); } catch (e) {} }
  if (cols.indexOf('pend') < 0) { try { await run(env, 'ALTER TABLE "المشاركات" ADD COLUMN pend'); } catch (e) {} }
  if (cols.indexOf('art') < 0) { try { await run(env, 'ALTER TABLE "المشاركات" ADD COLUMN art'); } catch (e) {} }   /* رقم المقال الذي حُوِّلت إليه المشاركة */
  postCol_ = true;
}
/* شارة «مشاركة من العضو»: عمود member في المقالات (يُضاف تلقائياً في القاعدة القائمة) */
let artCol_ = false;
async function ensureArtCol_(env) {
  if (artCol_) return;
  const cols = (await all(env, 'PRAGMA table_info("المقالات")')).map(r => r.name);
  if (cols.indexOf('member') < 0) { try { await run(env, 'ALTER TABLE "المقالات" ADD COLUMN member'); } catch (e) {} }
  artCol_ = true;
}
/* خريطة الأعضاء بمعرّفهم المشفَّر: الاسم والصورة والكود الحاليين */
async function memMap_(env) {
  await ensureCodes_(env);
  const o = {};
  for (const r of await all(env, 'SELECT uid, name, avatar, code, status FROM "الأعضاء"')) o[await uh_(r.uid)] = { name: S_(r.name), av: S_(r.avatar), c: S_(r.code), off: r.status === 'محذوف' };
  return o;
}
const memPub_ = (x, name) => x ? (x.off ? { n: 'محذوف', av: '', c: '' } : { n: x.name, av: x.av, c: x.c }) : { n: S_(name), av: '', c: '' };
/* بيانات العضو صاحب المشاركة (تُحفظ في المقال عند التحويل) */
async function subMember_(env, ref) {
  await ensurePostCol_(env);
  const x = await one(env, 'SELECT uid, name FROM "المشاركات" WHERE ref = ? ORDER BY _rowid LIMIT 1', ref);
  if (!x || !x.uid) return null;
  const m = memPub_((await memMap_(env))[x.uid], x.name);
  return { ref, h: S_(x.uid), n: m.n, av: m.av };
}
/* ربط المشاركة برقم المقال (أو فكّ الربط عند إزالة الشارة) */
async function linkSub_(env, mref, id) {
  if (mref === null) return;
  await ensurePostCol_(env);
  await run(env, `UPDATE "المشاركات" SET art = '' WHERE art = ?`, String(id));
  if (mref) await run(env, 'UPDATE "المشاركات" SET art = ? WHERE ref = ?', String(id), mref);
}
/* التحقق من مفاتيح ملفات مرفوعة مسبقاً قبل ربطها برسالة أو مشاركة */
async function mediaKeys_(env, v, flag, max) {
  const a = Array.isArray(v) ? v : v ? [v] : [];
  if (!a.length) return { list: [] };
  if (a.length > max) return { err: 'الحد الأقصى ' + max + ' ملفات' };
  if (!MEDIA_ON_(await cfg_(env), flag)) return { err: 'إرسال الصور والفيديو متوقف حالياً من الإدارة' };
  await ensureMedia_(env);
  const list = [];
  for (const x of a) {
    const k = String(x || '').split('?')[0].split('/').pop();
    if (!MEDIA_KEY_.test(k) || list.indexOf(k) >= 0) return { err: 'ملف غير صالح' };
    const ex = await mediaHas_(env, k);
    if (!ex) return { err: 'تعذّر العثور على الملف المرفوع، أعد المحاولة' };
    list.push(k);
  }
  return { list };
}
/* POST /upload?for=chat|post — جسم الطلب base64 نصاً خاماً (العميل يضغط الصورة JPEG؛ الفيديو mp4/webm). يتطلب جلسة عضو. */
export async function onUpload(ctx) {
  const { request, env } = ctx;
  try {
    if (!env.DB) return J({ error: 'DB binding missing' }, 500);
    if (request.method !== 'POST') return J({ error: 'method not allowed' }, 405);
    const forPost = new URL(request.url).searchParams.get('for') === 'post', forAv = new URL(request.url).searchParams.get('for') === 'avatar';
    const m = await memOf_(env, request.headers.get('x-token'));
    if (!m) return J({ error: 'expired' }, 401);
    if (m.status === 'محظور') return J({ error: 'حسابك محظور' }, 403);
    if (!forAv) { const e = rsErr_(m, 'media', 403); if (e) return e; }
    if (!forAv && !MEDIA_ON_(await cfg_(env), forPost ? 'mediaPosts' : 'mediaChat')) return J({ error: 'رفع الصور والفيديو متوقف حالياً من الإدارة' }, 403);
    if (Number(request.headers.get('content-length') || 0) > Math.ceil(VID_MAX_ * 4 / 3) + 1024) return J({ error: 'الملف كبير جداً' }, 413);
    if (!await claim_(env, 'up_' + m.uid, 3)) return J({ error: 'انتظر ثواني قبل رفع ملف آخر' }, 429);
    const b = (await request.text()).trim();
    if (b.length < 24 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b) || b.length % 4 === 1) return J({ error: 'ملف غير صالح' }, 400);
    const size = Math.floor(b.length * 3 / 4) - (b.endsWith('==') ? 2 : b.endsWith('=') ? 1 : 0);
    const h = atob(b.slice(0, 24)), c = i => h.charCodeAt(i);
    const isJ = c(0) === 0xFF && c(1) === 0xD8 && c(2) === 0xFF;
    const isM = c(4) === 0x66 && c(5) === 0x74 && c(6) === 0x79 && c(7) === 0x70;          /* ftyp: mp4 / mov */
    const isW = c(0) === 0x1A && c(1) === 0x45 && c(2) === 0xDF && c(3) === 0xA3;          /* webm */
    if (!isJ && !isM && !isW) return J({ error: 'نوع الملف غير مدعوم (صورة أو فيديو mp4/webm)' }, 400);
    if (forAv && !isJ) return J({ error: 'الصورة الشخصية يجب أن تكون صورة JPEG' }, 400);
    if (forAv && size > 400000) return J({ error: 'الصورة كبيرة جداً' }, 413);
    if (isJ && size > (env.MEDIA ? 6000000 : IMG_MAX_)) return J({ error: 'الصورة كبيرة جداً' }, 413);
    if (!isJ && size > VID_MAX_) return J({ error: 'الفيديو أكبر من ' + (VID_MAX_ / 1048576) + ' ميغابايت' }, 413);
    await ensureMedia_(env);
    const key = crypto.randomUUID() + (isJ ? '.jpg' : isM ? '.mp4' : '.webm'), now = new Date().toISOString();
    if (env.MEDIA) { /* R2: يُخزَّن الملف الفعلي (بايتات) لا base64 */
      const bytes = Uint8Array.from(atob(b), ch => ch.charCodeAt(0));
      await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: isJ ? 'image/jpeg' : isM ? 'video/mp4' : 'video/webm' } });
    }
    else if (isJ) await run(env, 'INSERT INTO media(k, data, created) VALUES(?, ?, ?)', key, b, now);
    else {
      try { for (let n = 0, i = 0; i < b.length; n++, i += VCH_CHARS_) await run(env, 'INSERT INTO media_v(k, n, size, data, created) VALUES(?, ?, ?, ?, ?)', key, n, size, b.slice(i, i + VCH_CHARS_), now); }
      catch (e) { try { await run(env, 'DELETE FROM media_v WHERE k = ?', key); } catch (x) {} throw e; }
    }
    return J({ ok: 1, key, kind: isJ ? 'image' : 'video', url: new URL(request.url).origin + '/media/' + key });
  } catch (e) {
    console.error('upload error:', e && (e.stack || e.message || e));
    return J({ error: 'تعذّر رفع الملف، أعد المحاولة' }, 500);
  }
}

async function ensureReq_(env) {
  if (reqReady_) return;
  await run(env, 'CREATE TABLE IF NOT EXISTS "طلبات المراسلة" (_rowid INTEGER PRIMARY KEY AUTOINCREMENT, "from" TEXT NOT NULL, "to" TEXT NOT NULL, status TEXT, date TEXT, UNIQUE("from", "to"))');
  reqReady_ = true;
}
/* إعدادات المحادثة لكل عضو: pin = تثبيت، arch = وقت الأرشفة (تعود للقائمة عند وصول رسالة جديدة)، rs = تقييد. تُنشأ تلقائياً عند أول استخدام. */
let csetReady_ = false;
async function ensureCs_(env) {
  if (csetReady_) return;
  await run(env, 'CREATE TABLE IF NOT EXISTS "إعدادات المحادثات" (_rowid INTEGER PRIMARY KEY AUTOINCREMENT, me TEXT NOT NULL, peer TEXT NOT NULL, pin TEXT, arch TEXT, rs TEXT, UNIQUE(me, peer))');
  csetReady_ = true;
}
/* أعمدة جديدة في رسائل الأعضاء: rx = تفاعلات JSON، rp = رقم الرسالة المردود عليها، ed = وقت التعديل. تُضاف تلقائيًّا مرة واحدة. */
let msgCols_ = false;
async function ensureMsgCols_(env) {
  if (msgCols_) return;
  const cols = (await all(env, 'PRAGMA table_info("رسائل الأعضاء")')).map(r => r.name);
  for (const c of ['rx', 'rp', 'ed', 'md']) if (cols.indexOf(c) < 0) { try { await run(env, 'ALTER TABLE "رسائل الأعضاء" ADD COLUMN ' + c); } catch (e) {} }
  msgCols_ = true;
}
const parseRx_ = v => { try { const o = JSON.parse(v || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (e) { return {}; } };
const RX_OK_ = ['👍', '❤️', '😂', '😮', '😢', '🙏'], rxNorm_ = x => String(x || '').replace(/\uFE0F/g, '');
const lastOf_ = async (env, id) => { for (const r of await all(env, 'SELECT uid, last FROM "الأعضاء"')) if (await uh_(r.uid) === id) return S_(r.last); return ''; };
/* live = بلا المحذوفين (للأصدقاء والاقتراحات). بدونها يظهر المحذوف باسمه + (محذوف) ليبقى سجل المراسلات مفهومًا */
const GRACE_DAYS_ = 30;                                   /* مهلة إيقاف الحساب قبل المسح النهائي */
const dn_ = n => { n = S_(n); return n === 'محذوف' ? n : n + ' (محذوف)'; };
const leftDays_ = d => Math.max(1, Math.ceil((Date.parse(d) - Date.now()) / 864e5));
const whoMap_ = async (env, live) => {
  const who = {};
  for (const r of await all(env, 'SELECT uid, name, avatar, code, status FROM "الأعضاء" ORDER BY _rowid')) {
    if (r.status === 'محظور') continue;
    const off = r.status === 'محذوف'; if (off && live) continue;
    const id = await uh_(r.uid);
    who[id] = Object.assign({ id, name: off ? dn_(r.name) : S_(r.name), av: S_(r.avatar), code: S_(r.code) }, off ? { off: 1 } : {});
  }
  return who;
};
async function chat_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور من المراسلة' });
  if (['send', 'edit', 'react'].indexOf(p.op) >= 0) { const e = rsErr_(m, 'msg'); if (e) return e; }
  if (p.op === 'send' && p.media) { const e = rsErr_(m, 'media'); if (e) return e; }
  await ensureCodes_(env);
  const me = await uh_(m.uid), peer = String(p.peer || ''), who = await whoMap_(env), on = {};
  Object.keys(who).forEach(k => { if (!who[k].off) on[k] = 1; });
  const blocks = await all(env, 'SELECT "by", blocked FROM "حظر المراسلة"'), blocked = (a, b) => blocks.some(r => r.by === a && r.blocked === b);
  const CH = () => all(env, 'SELECT * FROM "رسائل الأعضاء" WHERE "from" = ? OR "to" = ? ORDER BY _rowid', me, me);
  await ensureReq_(env);
  await ensureMsgCols_(env);
  const RQ = await all(env, 'SELECT * FROM "طلبات المراسلة" WHERE "from" = ? OR "to" = ?', me, me);
  const FR = await all(env, `SELECT "from", "to" FROM "الأصدقاء" WHERE status = 'ok' AND ("from" = ? OR "to" = ?)`, me, me);
  const rq = (a, b) => RQ.find(x => x.from === a && x.to === b);
  /* مسموح بالمراسلة الحرة: صديق، أو طلب تمت الموافقة عليه، أو محادثة فيها رسائل من الطرفين */
  const approved = (o, rows) => FR.some(x => x.from === o || x.to === o) || (rq(o, me) && rq(o, me).status === 'ok') || (rq(me, o) && rq(me, o).status === 'ok') || (rows.some(r => r.from === me && r.to === o) && rows.some(r => r.from === o && r.to === me));
  const tick = r => r.from === me ? (r.seen === 'نعم' ? 'read' : r.seen === 'وصل' ? 'dlv' : 'sent') : '';
  const setReq = (a, b, st) => run(env, `INSERT INTO "طلبات المراسلة"("from", "to", status, date) VALUES(?, ?, ?, ?) ON CONFLICT("from", "to") DO UPDATE SET status = excluded.status`, a, b, st, new Date().toISOString());
  if (p.op === 'enable') {
    if (p.on && !on[me]) await run(env, 'INSERT OR IGNORE INTO "تفعيل المراسلة"(member) VALUES(?)', me);
    if (!p.on) await run(env, 'DELETE FROM "تفعيل المراسلة" WHERE member = ?', me);
    return J({ ok: 1 });
  }
  if (p.op === 'list') {
    const rowsAll = await CH(), T = {};
    await ensureCs_(env);
    const CS = {}; (await all(env, 'SELECT * FROM "إعدادات المحادثات" WHERE me = ?', me)).forEach(r => { CS[r.peer] = r; });
    if (rowsAll.some(r => r.to === me && !r.seen)) await run(env, `UPDATE "رسائل الأعضاء" SET seen = 'وصل' WHERE "to" = ? AND (seen IS NULL OR seen = '')`, me);
    rowsAll.forEach(r => {
      const o = r.from === me ? r.to : r.from; if (!who[o]) return;
      const t = T[o] || (T[o] = Object.assign({ unread: 0 }, who[o]));
      t.last = (S_(r.text) || (r.md ? mdLbl_(r.md) : '')).slice(0, 60); t.date = S_(r.date); t.mine = r.from === me ? 1 : 0; t.tick = tick(r);
      if (r.to === me) { t.inAt = S_(r.date); if (r.seen !== 'نعم') t.unread++; }
    });
    const list = [];
    Object.values(T).forEach(t => {
      const cs = CS[t.id] || {};
      if (cs.pin) t.pin = 1;
      if (cs.arch && String(t.inAt || '') <= String(cs.arch)) t.arch = 1;
      if (cs.rs) { t.rs = 1; t.unread = 0; }
      if (blocked(me, t.id)) t.blk = 1;
      delete t.inAt;
      if (approved(t.id, rowsAll)) t.st = 'ok';
      else if (rowsAll.some(r => r.from === t.id && r.to === me)) { const q = rq(t.id, me); if (q && q.status === 'no') return; t.st = 'req'; }
      else t.st = 'wait';
      list.push(t);
    });
    return J({ on: true, list: list.sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || String(b.date).localeCompare(String(a.date))) });
  }
  if (p.op === 'find') {
    const q = String(p.q || '').trim().toLowerCase();
    if (!on[me] || q.length < 2) return J({ list: [] });
    return J({ list: Object.values(who).filter(w => w.id !== me && on[w.id] && !blocked(w.id, me) && String(w.name).toLowerCase().indexOf(q) >= 0).slice(0, 20) });
  }
  if (!who[peer] || peer === me) return J({ error: 'العضو غير متاح' });
  if (who[peer].off && (p.op === 'send' || p.op === 'react')) return J({ error: 'هذا الحساب محذوف ولا يمكن مراسلته' });
  if (p.op === 'open') {
    const rows = (await CH()).filter(r => (r.from === me && r.to === peer) || (r.from === peer && r.to === me));
    await ensureCs_(env);
    const restricted = !!(await one(env, `SELECT 1 AS x FROM "إعدادات المحادثات" WHERE me = ? AND peer = ? AND rs = '1'`, me, peer));
    const ok = approved(peer, rows), st = ok ? 'ok' : rows.some(r => r.from === peer && r.to === me) ? 'req' : 'wait';
    const byId = {}; rows.forEach(r => { byId[r._rowid] = r; });
    const list = rows.map(r => {
      const o = { id: r._rowid, mine: r.from === me, text: S_(r.text), date: S_(r.date), tick: tick(r) };
      if (r.md) o.md = S_(r.md).split(',');
      if (r.ed) o.ed = 1;
      const rx = parseRx_(r.rx), ks = Object.keys(rx);
      if (ks.length) { o.rx = {}; ks.forEach(k => { o.rx[rx[k]] = (o.rx[rx[k]] || 0) + 1; }); if (rx[me]) o.my = rx[me]; }
      const q = r.rp && byId[r.rp]; if (q) o.rp = { id: q._rowid, mine: q.from === me, text: (S_(q.text) || (q.md ? mdLbl_(q.md) : '')).slice(0, 80) };
      return o;
    }).slice(-100);
    /* القراءة تُسجَّل بعد الموافقة فقط؛ الطلب غير المقبول يظهر كـ"وصلت" */
    if (ok && !restricted) { if (rows.some(r => r.to === me && r.seen !== 'نعم')) await run(env, `UPDATE "رسائل الأعضاء" SET seen = 'نعم' WHERE "from" = ? AND "to" = ? AND (seen IS NULL OR seen <> 'نعم')`, peer, me); }
    else if (rows.some(r => r.to === me && !r.seen)) await run(env, `UPDATE "رسائل الأعضاء" SET seen = 'وصل' WHERE "from" = ? AND "to" = ? AND (seen IS NULL OR seen = '')`, peer, me);
    const showLast = STAFF_.indexOf(m.role) >= 0 || FR.some(x => x.from === peer || x.to === peer);   /* آخر ظهور: أصدقاء وإدارة فقط */
    return J({ peer: showLast ? Object.assign({}, who[peer], { last: await lastOf_(env, peer) }) : who[peer], blocked: blocked(me, peer), st, list });
  }
  if (p.op === 'block') {
    await run(env, 'DELETE FROM "حظر المراسلة" WHERE "by" = ? AND blocked = ?', me, peer);
    if (p.on) await run(env, 'INSERT OR IGNORE INTO "حظر المراسلة"("by", blocked) VALUES(?, ?)', me, peer);
    return J({ ok: 1 });
  }
  if (p.op === 'cset') {
    const k = ({ pin: 'pin', arch: 'arch', rs: 'rs' })[p.k]; if (!k) return J({ error: 'bad request' });
    await ensureCs_(env);
    await run(env, 'INSERT OR IGNORE INTO "إعدادات المحادثات"(me, peer) VALUES(?, ?)', me, peer);
    await run(env, 'UPDATE "إعدادات المحادثات" SET ' + k + ' = ? WHERE me = ? AND peer = ?', p.on ? (k === 'arch' ? new Date().toISOString() : '1') : '', me, peer);
    return J({ ok: 1 });
  }
  if (p.op === 'mkread') {
    const rows = (await CH()).filter(r => (r.from === me && r.to === peer) || (r.from === peer && r.to === me));
    if (!approved(peer, rows)) return J({ error: 'وافق على طلب المراسلة أولاً' });
    await ensureCs_(env);
    if (!(await one(env, `SELECT 1 AS x FROM "إعدادات المحادثات" WHERE me = ? AND peer = ? AND rs = '1'`, me, peer)))
      await run(env, `UPDATE "رسائل الأعضاء" SET seen = 'نعم' WHERE "from" = ? AND "to" = ? AND (seen IS NULL OR seen <> 'نعم')`, peer, me);
    return J({ ok: 1 });
  }
  if (p.op === 'report') {
    const rk = 'rep_' + me + peer;
    if (await kget(env, rk)) return J({ error: 'أرسلت بلاغاً عن هذا العضو مؤخراً' });
    const last = (await CH()).filter(r => r.from === peer && r.to === me).slice(-5).map(r => S_(r.text) || (r.md ? '[وسائط]' : ''));
    if (!last.length) return J({ error: 'لا توجد رسائل للإبلاغ عنها' });
    if (!await claim_(env, rk, 3600)) return J({ error: 'أرسلت بلاغاً عن هذا العضو مؤخراً' });
    await addMsg_(env, m.uid, 'member', ('بلاغ عن العضو: ' + who[peer].name + ' #' + who[peer].code + '\n' + last.join('\n')).slice(0, 1000));
    await bumpA_(env);
    return J({ ok: 1 });
  }
  if (p.op === 'edit') {
    const t = clean_(p.text); if (!t) return J({ error: 'اكتب نص الرسالة' });
    const r = await run(env, 'UPDATE "رسائل الأعضاء" SET text = ?, ed = ? WHERE _rowid = ? AND "from" = ? AND "to" = ?', t, new Date().toISOString(), Number(p.id) || 0, me, peer);
    if (!(r.meta && r.meta.changes)) return J({ error: 'لا يمكن تعديل هذه الرسالة' });
    return J({ ok: 1 });
  }
  if (p.op === 'react') {
    const e = p.e ? RX_OK_.find(x => rxNorm_(x) === rxNorm_(p.e)) : '';
    if (p.e && !e) return J({ error: 'bad request' });
    if (blocked(me, peer) || blocked(peer, me)) return J({ error: 'لا يمكن التفاعل في هذه المحادثة' });
    const rows = (await CH()).filter(r => (r.from === me && r.to === peer) || (r.from === peer && r.to === me));
    const row = rows.find(r => String(r._rowid) === String(p.id)); if (!row) return J({ error: 'الرسالة غير موجودة' });
    if (!approved(peer, rows)) return J({ error: 'التفاعل متاح بعد الموافقة على المراسلة' });
    const rx = parseRx_(row.rx); if (!e || rx[me] === e) delete rx[me]; else rx[me] = e;
    await run(env, 'UPDATE "رسائل الأعضاء" SET rx = ? WHERE _rowid = ?', JSON.stringify(rx), row._rowid);
    return J({ ok: 1 });
  }
  if (p.op === 'send') {
    const t = clean_(p.text), mr = await mediaKeys_(env, p.media, 'mediaChat', 1); if (mr.err) return J({ error: mr.err });
    if (!t && !mr.list.length) return J({ error: 'اكتب رسالتك أولاً' });
    if (!on[me] || !on[peer]) return J({ error: 'المراسلة غير مفعّلة لدى أحد الطرفين' });
    if (blocked(me, peer) || blocked(peer, me)) return J({ error: 'لا يمكن إرسال رسالة لهذا العضو' });
    const prs = (await CH()).filter(r => (r.from === me && r.to === peer) || (r.from === peer && r.to === me));
    if (!approved(peer, prs)) {
      if (prs.some(r => r.from === peer && r.to === me)) await setReq(peer, me, 'ok');          /* الرد على طلب = موافقة */
      else if (prs.some(r => r.from === me && r.to === peer)) return J({ error: 'بانتظار موافقة العضو على المراسلة' });
      else await setReq(me, peer, 'pending');                                                     /* أول رسالة لغير صديق = طلب */
    }
    if (!await claim_(env, 'ch_' + me, 5)) return J({ error: 'انتظر ثواني قبل الإرسال' });
    const rpRow = p.rp ? prs.find(r => String(r._rowid) === String(p.rp)) : null;
    await run(env, 'INSERT INTO "رسائل الأعضاء"("from", "to", text, date, seen, rp, md) VALUES(?, ?, ?, ?, ?, ?, ?)', me, peer, t, new Date().toISOString(), '', rpRow ? rpRow._rowid : null, mr.list[0] || null);
    return J({ ok: 1 });
  }
  if (p.op === 'reqok') { await setReq(peer, me, 'ok'); return J({ ok: 1 }); }
  if (p.op === 'reqno') { await setReq(peer, me, 'no'); return J({ ok: 1 }); }
  return J({ error: 'bad request' });
}

/* ============ المتابعة (Code-5 18-watch) ============ */
async function watch_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  const h = await uh_(m.uid), ref = String(p.ref || '');
  if (p.op === 'toggle') {
    await run(env, 'DELETE FROM "متابعة المنشورات" WHERE h = ? AND ref = ?', h, ref);
    if (p.on) {
      if (!await one(env, 'SELECT 1 AS x FROM "المقالات" WHERE id = ?', ref)) return J({ error: 'المنشور غير موجود' });
      await run(env, 'INSERT OR REPLACE INTO "متابعة المنشورات"(h, ref, last) VALUES(?, ?, ?)', h, ref, new Date().toISOString());
    }
  } else if (p.op === 'seen') await run(env, 'UPDATE "متابعة المنشورات" SET last = ? WHERE h = ? AND ref = ?', new Date().toISOString(), h, ref);
  return J({ ok: 1, list: (await all(env, 'SELECT ref FROM "متابعة المنشورات" WHERE h = ? ORDER BY _rowid', h)).map(x => String(x.ref)) });
}
async function watchNotes_(env, h) {
  const W = await all(env, 'SELECT ref, last FROM "متابعة المنشورات" WHERE h = ? ORDER BY _rowid', h), L = [];
  if (!W.length) return L;
  const refs = W.map(x => String(x.ref)), ph = refs.map(() => '?').join(',');
  const T = {}; (await all(env, `SELECT id, title FROM "المقالات" WHERE id IN (${ph})`, ...refs)).forEach(r => { T[r.id] = r.title; });
  const C = await all(env, `SELECT ref, date FROM "التعليقات" WHERE status = 'معتمد' AND uid <> ? AND ref IN (${ph})`, h, ...refs);
  W.forEach(x => {
    const n = C.filter(r => String(r.ref) === String(x.ref) && new Date(r.date) > new Date(x.last)).length;
    if (n && T[x.ref]) L.push({ text: 'تعليقات جديدة في «' + T[x.ref] + '» (' + n + ')', go: 'a-' + x.ref });
  });
  return L;
}

/* ============ الأصدقاء (Code-5 16-friends) ============ */
async function friends_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور' });
  await ensureCodes_(env);
  const me = await uh_(m.uid), peer = String(p.peer || ''), who = await whoMap_(env, true), on = {};
  Object.keys(who).forEach(k => { on[k] = 1; });
  const blocks = await all(env, 'SELECT "by", blocked FROM "حظر المراسلة"'), blocked = (a, b) => blocks.some(r => (r.by === a && r.blocked === b) || (r.by === b && r.blocked === a));
  const all_ = await all(env, 'SELECT * FROM "الأصدقاء" ORDER BY _rowid'), pair = x => (x.from === me && x.to === peer) || (x.from === peer && x.to === me);
  const friendsOf = u => all_.filter(x => x.status === 'ok' && (x.from === u || x.to === u)).map(x => x.from === u ? x.to : x.from);
  const F = friendsOf(me).filter(u => who[u] && !blocked(me, u));
  const incoming = all_.filter(x => x.to === me && x.status === 'pending' && who[x.from] && !blocked(me, x.from)).map(x => who[x.from]);
  if (p.op === 'list') {
    const mine = all_.filter(x => x.from === me || x.to === me).map(x => x.from === me ? x.to : x.from), sg = {};
    F.forEach(f => friendsOf(f).forEach(u => { if (u !== me && mine.indexOf(u) < 0 && who[u] && on[u] && on[me] && !blocked(me, u)) sg[u] = who[u]; }));
    return J({ friends: F.map(u => who[u]), incoming: incoming, sent: all_.filter(x => x.from === me && x.status === 'pending' && who[x.to]).map(x => who[x.to]), suggest: Object.values(sg).slice(0, 20) });
  }
  if (p.op === 'notes') {
    const L = incoming.map(u => ({ text: 'طلب صداقة من ' + u.name, go: 'friends' }));
    all_.filter(x => x.from === me && x.status === 'ok' && who[x.to]).slice(-5).forEach(x => L.push({ text: who[x.to].name + ' صديقك الآن', go: 'friends' }));
    await ensureCs_(env);
    const RS_ = {}; (await all(env, `SELECT peer FROM "إعدادات المحادثات" WHERE me = ? AND rs = '1'`, me)).forEach(r => { RS_[r.peer] = 1; });
    if ((await all(env, `SELECT "from" FROM "رسائل الأعضاء" WHERE "to" = ? AND (seen IS NULL OR seen <> 'نعم')`, me)).some(x => who[x.from] && !RS_[x.from])) L.push({ text: 'لديك رسائل جديدة من الأعضاء', go: 'chats' });
    if (await one(env, `SELECT 1 AS x FROM "المراسلات" WHERE uid = ? AND "from" = 'admin' AND (seen IS NULL OR seen = '') LIMIT 1`, S_(m.uid))) L.push({ text: 'لديك رد جديد من الإدارة', go: 'messages' });
    const tag = '@' + m.name, A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', mine = S_((await one(env, 'SELECT code FROM "الأعضاء" WHERE uid = ?', m.uid) || {}).code);
    const dec = t => { const out = []; String(t).replace(/\u2060([\u200b\u200c]{25})/g, (_, z) => { let c = ''; for (let i = 0; i < 25; i += 5) { let v = 0; for (let k = 0; k < 5; k++) v = v * 2 + (z.charAt(i + k) === '\u200c' ? 1 : 0); c += A.charAt(v); } out.push(c); return ''; }); return out; };
    (await all(env, `SELECT ref, text, uid FROM "التعليقات" WHERE status = 'معتمد' ORDER BY _rowid DESC LIMIT 300`)).filter(r => who[r.uid] && !blocked(me, r.uid) && ((F.indexOf(r.uid) >= 0 && (S_(r.text) + ' ').indexOf(tag + ' ') >= 0) || (mine && (F.indexOf(r.uid) >= 0 || on[me]) && dec(r.text).indexOf(mine) >= 0))).slice(0, 10)
      .forEach(r => L.push({ text: who[r.uid].name + ' أشار إليك في تعليق', go: 'a-' + r.ref }));
    (await watchNotes_(env, me)).forEach(x => L.push(x));
    return J({ list: L });
  }
  if (p.op === 'who') {
    const c = String(p.code || '').toUpperCase(), u = Object.values(await whoMap_(env)).find(w => w.code === c);
    if (!u) return J({ error: 'العضو غير موجود' });
    const rel = all_.filter(x => (x.from === me && x.to === u.id) || (x.from === u.id && x.to === me))[0];
    await ensureMemCols_(env);
    let created = '', last = '', row = null; for (const r of await all(env, 'SELECT * FROM "الأعضاء" ORDER BY _rowid')) if (await uh_(r.uid) === u.id) { created = S_(r.created); last = S_(r.last); row = r; break; }
    if (u.off) return J({ u: { id: u.id, name: u.name, av: u.av, code: u.code, joined: created, off: 1 }, me: false, rel: 'none', can: false });
    /* الإحصاءات للإدارة فقط، وآخر ظهور للأصدقاء والإدارة فقط */
    const staff = STAFF_.indexOf(m.role) >= 0, U = { id: u.id, name: u.name, av: u.av, code: u.code, joined: created };
    if (staff) U.cn = (await one(env, `SELECT COUNT(*) AS n FROM "التعليقات" WHERE uid = ? AND status = 'معتمد'`, u.id)).n;
    const friend = !!(rel && rel.status === 'ok'), self = u.id === me, pv = privOf_(row && row.priv), ok = k => canSee_(pv[k], self, friend);
    if (staff || ok('last')) U.last = last;
    if (row) {
      if (S_(row.bio) && ok('bio')) U.bio = S_(row.bio);
      if (S_(row.birth) && ok('birth')) U.birth = S_(row.birth);
      if (ageOf_(row.birth) != null && ok('age')) U.age = ageOf_(row.birth);
      if (S_(row.email) && ok('email')) U.email = S_(row.email);
    }
    return J({ u: U,
      me: u.id === me, rel: !rel ? 'none' : rel.status === 'ok' ? 'friend' : rel.from === me ? 'sent' : 'incoming', can: !!on[me] && !!on[u.id] && !blocked(me, u.id) });
  }
  if (p.op === 'name') { const q = String(p.name || '').trim(); return J({ list: Object.values(who).filter(w => w.name === q).slice(0, 8) }); }
  if (!who[peer] || peer === me) return J({ error: 'العضو غير متاح' });
  const found = all_.filter(pair)[0];
  if (p.op === 'add') {
    if (!on[me] || !on[peer] || blocked(me, peer)) return J({ error: 'لا يمكن إرسال الطلب' });
    if (found) return J({ error: 'يوجد طلب أو صداقة بالفعل' });
    if (all_.filter(x => x.from === me && x.status === 'pending').length >= 30) return J({ error: 'لديك طلبات معلقة كثيرة' });
    /* إدراج ذرّي: لا يُنشأ طلبان متقابلان إذا تسابق الطرفان */
    const r = await run(env, `INSERT INTO "الأصدقاء"("from", "to", status, date) SELECT ?, ?, 'pending', ? WHERE NOT EXISTS (SELECT 1 FROM "الأصدقاء" WHERE ("from" = ? AND "to" = ?) OR ("from" = ? AND "to" = ?))`, me, peer, new Date().toISOString(), me, peer, peer, me);
    if (!(r.meta && r.meta.changes)) return J({ error: 'يوجد طلب أو صداقة بالفعل' });
    return J({ ok: 1 });
  }
  if (p.op === 'accept') {
    if (!found || found.to !== me || blocked(me, peer)) return J({ error: 'الطلب غير متاح' });
    await run(env, `UPDATE "الأصدقاء" SET status = 'ok' WHERE _rowid = ?`, found._rowid); return J({ ok: 1 });
  }
  if (p.op === 'remove') { await run(env, 'DELETE FROM "الأصدقاء" WHERE ("from" = ? AND "to" = ?) OR ("from" = ? AND "to" = ?)', me, peer, peer, me); return J({ ok: 1 }); }
  return J({ error: 'bad request' });
}

/* ============ أدوات المقال (Code-5 15-article-tools) ============ */
async function reactors_(env, p) {
  if (!await memOf_(env, p.token)) return J({ error: 'expired' });
  await ensureCodes_(env);
  const who = {}, counts = {}, list = []; let total = 0, guests = 0;
  for (const r of await all(env, 'SELECT uid, name, code, status FROM "الأعضاء"')) who[await uh_(r.uid)] = r.status === 'محذوف' ? { n: 'محذوف', c: '' } : { n: S_(r.name), c: S_(r.code) };
  (await all(env, 'SELECT * FROM "التفاعلات" WHERE id = ? ORDER BY _rowid', String(p.ref))).forEach(r => {
    total++; counts[r.reaction] = (counts[r.reaction] || 0) + 1;
    if (who[r.device]) list.push({ name: who[r.device].n, code: who[r.device].c, k: r.reaction }); else guests++;
  });
  return J({ total: total, counts: counts, list: list.slice(0, 300), guests: guests });
}
async function reportArt_(env, p) {
  const m = await memOf_(env, p.token); if (!m) return J({ error: 'expired' });
  if (m.status === 'محظور') return J({ error: 'حسابك محظور' });
  const a = await one(env, 'SELECT id, title FROM "المقالات" WHERE id = ?', String(p.ref)), why = clean_(p.text);
  if (!a || !why) return J({ error: 'بيانات البلاغ ناقصة' });
  if (!await claim_(env, 'ra_' + m.uid + '_' + a.id, 3600)) return J({ error: 'سبق إرسال بلاغ عن هذا المنشور' });
  await addMsg_(env, m.uid, 'member', ('بلاغ عن منشور: ' + a.title + ' (' + a.id + ')\n' + why).slice(0, 1000));
  await bumpA_(env);
  return J({ ok: 1 });
}

/* ---- توزيع إجراءات الأعضاء العامة (MEMA_) ---- */
const MEMA_ = {
  watch: watch_, friends: friends_, reactors: reactors_, reportArt: reportArt_, chat: chat_, myMsgs: myMsgs_, sendMsg: sendMsg_, appeal: appeal_, profile: profile_, saveProfile: saveProfile_, setAvatar: setAvatar_, eraseMe: eraseMe_, linkEmail: linkEmail_, linkPhone: linkPhone_,
  authGoogle: memLogin_, authFb: memLogin_, authFire: memLogin_, phReg: phReg_, phLogin: phLogin_, phReset: phReset_, delMine: delMine_, mySubs: mySubs_, mySub: mySub_, editSub: editSub_,
  me: async (env, p) => { const m = await memOf_(env, p.token); return m && m.status !== 'محظور' ? J({ me: await pubMe_(m, env) }) : J({ error: 'expired' }); }
};

/* ============ نقطة الدخول ============ */
export async function onRequest(ctx) {
  const { request, env } = ctx;
  try {
    if (!env.DB) return J({ error: 'DB binding missing' }, 500);
    if (Math.random() < 0.02) await run(env, 'DELETE FROM kv WHERE exp <> 0 AND exp < ?', Date.now()); /* تنظيف عرضي لمفاتيح انتهت */
    if (request.method === 'GET') return await doGet(env, new URL(request.url).searchParams);
    if (request.method === 'POST') return await doPost(env, request);
    return J({ error: 'method not allowed' }, 405);
  } catch (e) {
    console.error('API error:', e && (e.stack || e.message || e));
    return J({ error: 'server error' }, 500);
  }
}

/* ============================================================
   نقل الصور والفيديو القديمة من D1 إلى R2 تدريجياً.
   يُستدعى من cron (كل 10 دقائق) ينقل كل الوسائط دفعة واحدة، ثم يتوقف نهائياً عند الانتهاء.
   لا يحذف من D1 إلا بعد التأكد أن حجم الملف في R2 يطابق الأصل.
   ============================================================ */
export async function migrateMedia_(env) {
  if (!env.MEDIA || !env.DB) return;
  if (await kget(env, 'r2mig_done')) return;
  await ensureMedia_(env);
  const dec = s => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  let budget = 64 * 1024 * 1024, moved = 0;   /* كل شيء دفعة واحدة */
  const imgs = (await env.DB.prepare('SELECT k FROM media LIMIT 500').all()).results || [];
  for (const r of imgs) {
    if (budget <= 0) break;
    const row = await one(env, 'SELECT data FROM media WHERE k = ?', r.k); if (!row) continue;
    const bytes = dec(row.data);
    await env.MEDIA.put(r.k, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    const h = await env.MEDIA.head(r.k);
    if (h && h.size === bytes.length) { await run(env, 'DELETE FROM media WHERE k = ?', r.k); moved++; }
    budget -= bytes.length;
  }
  const vids = (await env.DB.prepare('SELECT k, size FROM media_v WHERE n = 0 LIMIT 100').all()).results || [];
  for (const v of vids) {
    if (budget <= 0) break;
    const size = Number(v.size), out = new Uint8Array(size), CH = 524286;
    let got = 0;
    for (let n = 0; n * CH < size; n++) {
      const row = await one(env, 'SELECT data FROM media_v WHERE k = ? AND n = ?', v.k, n);
      if (!row) break;
      const u = dec(row.data); out.set(u, n * CH); got += u.length;
    }
    if (got !== size) { console.error('migrateMedia_: ناقص', v.k, got, size); continue; }
    await env.MEDIA.put(v.k, out, { httpMetadata: { contentType: /\.webm$/.test(v.k) ? 'video/webm' : 'video/mp4' } });
    const h = await env.MEDIA.head(v.k);
    if (h && h.size === size) { await run(env, 'DELETE FROM media_v WHERE k = ?', v.k); moved++; }
    budget -= size;
  }
  if (!imgs.length && !vids.length) await kset(env, 'r2mig_done', '1');
  if (moved) console.log('migrateMedia_: نُقل', moved, 'ملف إلى R2');
}

/* ============ إدارة وسائط R2 (للمالك فقط) ============ */
const MKEY_G_ = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|mp4|webm)/g;
/* مفاتيح الوسائط داخل صف/نص */
function mediaKeysIn_(v) { const s = typeof v === 'string' ? v : JSON.stringify(v), out = new Set(); MKEY_G_.lastIndex = 0; let m; while ((m = MKEY_G_.exec(s))) out.add(m[0]); return [...out]; }
/* يحذف الملفات التي لم يعد يشير إليها أي محتوى (بعد حذف مشاركة أو خبر)؛ لا يعطّل الحذف نفسه عند الخطأ */
async function mediaGc_(env, keys) {
  try {
    if (!keys || !keys.length) return;
    const refs = await mediaRefs_(env);
    for (const k of keys) if (MEDIA_KEY_.test(k) && !refs.has(k)) await mediaDel_(env, k);
  } catch (e) { console.error('mediaGc', e && (e.stack || e)); }
}
/* كل مفاتيح الوسائط المذكورة في أي جدول أو إعداد (مقالات، مشاركات، أعضاء، تعليقات، مراسلات، kv) */
async function mediaRefs_(env) {
  const set = new Set(), scan = s => { MKEY_G_.lastIndex = 0; let m; while ((m = MKEY_G_.exec(s))) set.add(m[0]); };
  for (const t of ['المقالات', 'المشاركات', 'الأعضاء', 'التعليقات', 'المراسلات', 'رسائل الأعضاء']) {
    let rows = []; try { rows = (await env.DB.prepare('SELECT * FROM "' + t + '"').all()).results || []; } catch (e) {}
    for (const r of rows) scan(JSON.stringify(r));
  }
  try { for (const r of ((await env.DB.prepare("SELECT v FROM kv WHERE v LIKE '%/media/%'").all()).results || [])) scan(String(r.v)); } catch (e) {}
  return set;
}
async function mediaH_(env, p, me) {
  if (['mediaList', 'mediaDel', 'mediaPurge'].indexOf(p.action) < 0) return;
  if (me.role !== 'owner') return J({ error: 'هذا الإجراء للمالك فقط' }, 403);
  if (!env.MEDIA) return J({ error: 'ربط R2 (MEDIA) غير مفعّل' });
  switch (p.action) {
    case 'mediaList': {
      const refs = await mediaRefs_(env);
      const l = await env.MEDIA.list({ limit: 200, cursor: p.cursor ? String(p.cursor) : undefined });
      const items = (l.objects || []).filter(o => MEDIA_KEY_.test(o.key)).map(o => ({ k: o.key, size: o.size, up: o.uploaded ? new Date(o.uploaded).toISOString() : '', used: refs.has(o.key) }));
      let d1 = 0; try { d1 = (await one(env, 'SELECT (SELECT COUNT(*) FROM media) + (SELECT COUNT(*) FROM media_v WHERE n = 0) AS n') || {}).n || 0; } catch (e) {}
      return J({ items, cursor: l.truncated ? l.cursor : '', d1 });
    }
    case 'mediaDel': {
      const ks = (Array.isArray(p.keys) ? p.keys : []).map(String).filter(k => MEDIA_KEY_.test(k)).slice(0, 100);
      if (!ks.length) return J({ error: 'لم يُحدَّد ملف' });
      const refs = p.force ? new Set() : await mediaRefs_(env), deleted = [], skipped = [];
      for (const k of ks) { if (refs.has(k)) { skipped.push(k); continue; } await mediaDel_(env, k); deleted.push(k); }
      return J({ ok: 1, deleted, skipped });
    }
    case 'mediaPurge': {   /* حذف الملفات غير المستخدمة والأقدم من 24 ساعة */
      const refs = await mediaRefs_(env), cut = Date.now() - 864e5;
      let cursor, n = 0, bytes = 0;
      do {
        const l = await env.MEDIA.list({ limit: 500, cursor });
        for (const o of (l.objects || [])) {
          if (n >= 500) break;
          if (!MEDIA_KEY_.test(o.key) || refs.has(o.key) || !o.uploaded || new Date(o.uploaded).getTime() > cut) continue;
          await mediaDel_(env, o.key); n++; bytes += o.size || 0;
        }
        cursor = l.truncated && n < 500 ? l.cursor : undefined;
      } while (cursor);
      return J({ ok: 1, n, bytes });
    }
  }
}
