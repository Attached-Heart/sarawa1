-- schema.sql: Cloudflare D1 schema for the Arabic magazine backend
-- Apply once:  npx wrangler d1 execute <DB_NAME> --local  --file=schema.sql
--              npx wrangler d1 execute <DB_NAME> --remote --file=schema.sql
--
-- Conventions:
--  * One table per former Google Sheet, column keys exactly as SCH_ in Code-1-core.gs.
--  * Every data table has _rowid INTEGER PRIMARY KEY AUTOINCREMENT.
--    The API exposes sheet-style row numbers as (_rowid + 1) and translates back (row - 1) on writes.
--  * Columns that hold user/sheet values are declared WITHOUT a type (SQLite "NONE" affinity),
--    so a number stays a number and text stays text, like a Sheets cell. This keeps JSON output
--    identical to the .gs version (e.g. article id and views come back as numbers).
--  * "from", "to", "by" are SQL keywords: always quote them in queries.
--  * Dates are stored as ISO-8601 strings.

PRAGMA foreign_keys = OFF;

-- 1) المقالات -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "المقالات" (
  _rowid    INTEGER PRIMARY KEY AUTOINCREMENT,
  id        INTEGER NOT NULL UNIQUE,   -- numeric auto-increment (max existing + 1), assigned by saveArticle
  title, section, body, img, date, status, fb, author, subtitle, views, tags,
  breaking, pick, editor, updated, video, gallery, eventdate, place, acode,
  member                               -- شارة «مشاركة من العضو» JSON: { ref, h, n, av } (تُضاف تلقائياً في القواعد القائمة)
);
CREATE INDEX IF NOT EXISTS idx_art_status ON "المقالات"(status);

-- 2) التعليقات ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "التعليقات" (
  _rowid  INTEGER PRIMARY KEY AUTOINCREMENT,
  ref, date, type, name, contact, text, status, reply,
  id      TEXT UNIQUE,                 -- 'c' + 8 chars of a UUID
  parent, uid, avatar                  -- uid = public member handle uh_(uid)
);
CREATE INDEX IF NOT EXISTS idx_com_ref ON "التعليقات"(ref);
CREATE INDEX IF NOT EXISTS idx_com_uid ON "التعليقات"(uid);

-- 3) الأعضاء --------------------------------------------------------------
-- ملاحظة: الأعمدة bio..avp تُضاف تلقائياً في قاعدة قائمة عند أول استخدام (ensureMemCols_)، فلا حاجة لتنفيذ شيء يدوياً.
CREATE TABLE IF NOT EXISTS "الأعضاء" (
  _rowid   INTEGER PRIMARY KEY AUTOINCREMENT,
  uid      TEXT NOT NULL UNIQUE,       -- 'g_<googleSub>' or 'f_<facebookId>'
  provider, name, email, avatar, role, status, created, last,
  bio,                                 -- نبذة (حتى 200 حرف)
  birth,                               -- تاريخ الميلاد YYYY-MM-DD
  fb, gl,                              -- رابط فيسبوك / رابط جوجل (من نطاقاتهما فقط)
  priv,                                -- خصوصية الحقول JSON: { email, birth, age, fb, gl, last, bio } = me | friends | all
  avc,                                 -- الصورة التي رفعها العضو (فارغة = صورة حسابه)
  avp,                                 -- صورة حسابه الأصلية من جوجل/فيسبوك (للاستعادة)
  phone,                               -- رقم الهاتف المؤكَّد (تُضاف تلقائياً في قاعدة قائمة)
  emv,                                 -- '1' = البريد مؤكَّد (تُضاف تلقائياً في قاعدة قائمة)
  delat,                               -- موعد المسح النهائي (ISO) بعد 30 يومًا من حذف العضو لحسابه؛ فارغ = لا مسح مجدول. تُضاف تلقائيًا
  rs,                                  -- قيود الحساب المؤقتة JSON: { site|msg|comment|post|react|media|adm: { u: وقت الانتهاء ISO أو فارغ = حتى الرفع اليدوي, r: السبب } } (تُضاف تلقائياً في قاعدة قائمة)
  code     TEXT UNIQUE                 -- 5-char code, NULL until ensureCodes_ assigns it
);

-- 4) التفاعلات ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "التفاعلات" (
  _rowid   INTEGER PRIMARY KEY AUTOINCREMENT,
  id       TEXT NOT NULL,              -- article id (as string, from ref)
  device   TEXT NOT NULL,              -- uh_(uid) for members, contact string for guests
  reaction TEXT,
  date,
  UNIQUE(id, device)
);
CREATE INDEX IF NOT EXISTS idx_rx_device ON "التفاعلات"(device);

-- 5) the rest ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "المشاركات" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  ref, date, type, name, contact, text, status,
  media,                               -- مفاتيح الصور/الفيديو مفصولة بفاصلة (تُضاف تلقائياً في القواعد القائمة)
  uid, pend,                           -- العضو صاحب المشاركة / تعديل معلّق
  art                                  -- رقم المقال الذي حُوِّلت إليه المشاركة
);

CREATE TABLE IF NOT EXISTS "الاشتراكات" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  ref, date, type, name, contact, text, status
);

CREATE TABLE IF NOT EXISTS "الاستطلاع" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  ref, date, type, name, contact, text, status
);

CREATE TABLE IF NOT EXISTS "الأحداث" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  ref, date, type, name, contact, text, status
);

CREATE TABLE IF NOT EXISTS "إشعارات الإدارة" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  id, date, title, body, link, status
);

CREATE TABLE IF NOT EXISTS "نشر فيسبوك" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  id, date, post_id, error
);

CREATE TABLE IF NOT EXISTS "المستخدمين" (
  _rowid   INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,       -- stored lower-case
  password, role, active, name         -- password = salt:sha256hex(salt+password)
);

CREATE TABLE IF NOT EXISTS "السجل" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  date, user, action, ref
);

CREATE TABLE IF NOT EXISTS "المراسلات" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  id     TEXT UNIQUE,
  uid, "from", text, date, seen, staff
);
CREATE INDEX IF NOT EXISTS idx_msg_uid ON "المراسلات"(uid);

CREATE TABLE IF NOT EXISTS "رسائل الأعضاء" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  "from", "to", text, date, seen,
  rx,   -- تفاعلات JSON: { handle: emoji }
  rp,   -- _rowid للرسالة المردود عليها
  ed,   -- وقت التعديل (NULL = لم تُعدَّل)
  md    -- مفتاح صورة/فيديو مرفق (يُضاف تلقائياً في قواعد البيانات القائمة)
);
CREATE INDEX IF NOT EXISTS idx_chat_from ON "رسائل الأعضاء"("from");
CREATE INDEX IF NOT EXISTS idx_chat_to   ON "رسائل الأعضاء"("to");

CREATE TABLE IF NOT EXISTS "تفعيل المراسلة" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  member TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS "حظر المراسلة" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  "by" TEXT NOT NULL, blocked TEXT NOT NULL,
  UNIQUE("by", blocked)
);

CREATE TABLE IF NOT EXISTS "الأصدقاء" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  "from" TEXT NOT NULL, "to" TEXT NOT NULL, status, date,
  UNIQUE("from", "to")
);
CREATE INDEX IF NOT EXISTS idx_fr_to ON "الأصدقاء"("to");

CREATE TABLE IF NOT EXISTS "متابعة المنشورات" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  h TEXT NOT NULL, ref TEXT NOT NULL, last,
  UNIQUE(h, ref)                       -- one watch row per member+post (makes toggle atomic)
);

-- Key-value store: replaces ScriptProperties (exp = 0, never expires) and CacheService (exp = epoch ms).
-- 'cfg' holds the former الإعدادات!A1 JSON. Expiry is checked on read.
CREATE TABLE IF NOT EXISTS "kv" (
  k   TEXT PRIMARY KEY,
  v   TEXT,
  exp INTEGER NOT NULL DEFAULT 0
);

-- طلبات المراسلة بين غير الأصدقاء (pending = بانتظار الموافقة، ok = موافَق، no = مرفوض).
-- يُنشأ تلقائياً عند أول استخدام، وهذا السطر لمن يفضّل إنشاءه يدوياً.
CREATE TABLE IF NOT EXISTS "طلبات المراسلة" (
  _rowid INTEGER PRIMARY KEY AUTOINCREMENT,
  "from" TEXT NOT NULL, "to" TEXT NOT NULL, status, date,
  UNIQUE("from", "to")
);
-- حالة الرسالة في "رسائل الأعضاء".seen:  ''/NULL = أُرسلت ✓ ، 'وصل' = وصلت ✓✓ ، 'نعم' = قُرئت ✓✓ ملوّنة

-- الوسائط المرفوعة من الأعضاء (تُنشأ تلقائياً عند أول رفع؛ هنا لمن يفضّل إنشاءها يدوياً).
-- media: صور JPEG بصيغة base64. media_v: الفيديو مقسّم إلى أجزاء (n = 0,1,2...) و size = الحجم الكلي بالبايت.
-- الإيقاف من لوحة التحكم: «الربط والنشر» → صلاحيات الأعضاء (cfg.mediaChat / cfg.mediaPosts).
CREATE TABLE IF NOT EXISTS media (k TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT);
CREATE TABLE IF NOT EXISTS media_v (k TEXT NOT NULL, n INTEGER NOT NULL, size INTEGER, data TEXT NOT NULL, created TEXT, PRIMARY KEY(k, n));

-- الهويات المربوطة: بريد أو هاتف أُضيف بعد التأكيد لحساب قائم فيدخل به العضو إلى نفس الحساب (يُنشأ تلقائياً عند أول استخدام).
-- ext = معرّف دخول فايرباس (e_<localId>) ، member = uid الحساب الأصلي ، kind = email | phone
CREATE TABLE IF NOT EXISTS "الهويات" (ext TEXT PRIMARY KEY, member TEXT NOT NULL, kind TEXT, date TEXT);
CREATE INDEX IF NOT EXISTS idx_ident_member ON "الهويات"(member);
