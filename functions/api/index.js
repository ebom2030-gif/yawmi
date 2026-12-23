// D1: yawmi-db (5951d5bd-9a48-4415-a0c4-6f02c0eb5d4d) مربوطة باسم DB في إعدادات مشروع yawmi-dmc
// يومي — خادم Cloudflare الكامل (v111): Cloudflare هو المصدر الوحيد للبيانات والدخول والصلاحيات لكل المستخدمين وكل المساحات.
// • الدخول والجلسات وكلمات المرور (PBKDF2) والصلاحيات وسير العمل والمشاريع والعملاء والملاحظات… كلها في D1 مباشرة.
// • Google لم يعد طرفاً في أي قراءة أو حفظ: يصله نسخة احتياطية من كل تعديل في الخلفية (outbox)، ويبقى فقط لخدمات Google
//   نفسها (التقويم، رفع الملفات إلى Drive، Notability، To Do، البريد الوارد، رسائل البريد والملخص الصباحي).
// • الانتقال تلقائي وبدون أي إعداد: أول دخول لكل مستخدم يتحقق من كلمة المرور عند Google مرة واحدة، ثم تُحفظ بصمتها هنا.
// • مفتاح طوارئ: cfg native:<tn> = '0' يعيد المساحة لوضع التمرير إلى Google كما كانت.
const GAS = 'https://script.google.com/macros/s/AKfycbwgvjkn2Op3hg-sSwxMi3PJO4MmIot0udoa8FXKOGTK9LBjqKuGtqlLYY1FaAkMwnI9/exec';
const RECONCILE_MIN = 5, KEEPALIVE_MIN = 20, IDLE = 30 * 60000, PRIV_MIN = 15, SESSION_DAYS = 30, MAXTRY = 5;
const H = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-yw-gw': '1' };
const J = v => JSON.stringify(v ?? null);
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS items (tn TEXT NOT NULL DEFAULT '', id TEXT NOT NULL, owner TEXT, space TEXT, due TEXT, done INTEGER DEFAULT 0, title TEXT, data TEXT NOT NULL, updated_at INTEGER, PRIMARY KEY (tn, id))`,
  `CREATE TABLE IF NOT EXISTS projects (tn TEXT NOT NULL DEFAULT '', id TEXT NOT NULL, name TEXT, status TEXT, space TEXT, data TEXT NOT NULL, updated_at INTEGER, PRIMARY KEY (tn, id))`,
  `CREATE TABLE IF NOT EXISTS bo_transfers (tn TEXT NOT NULL DEFAULT '', id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER, PRIMARY KEY (tn, id))`,
  `CREATE INDEX IF NOT EXISTS bo_transfers_tn_date ON bo_transfers (tn, updated_at)`,
  `CREATE TABLE IF NOT EXISTS contacts (tn TEXT NOT NULL DEFAULT '', id TEXT NOT NULL, name TEXT, cat TEXT, space TEXT, data TEXT NOT NULL, updated_at INTEGER, PRIMARY KEY (tn, id))`,
  `CREATE TABLE IF NOT EXISTS users (tn TEXT NOT NULL DEFAULT '', id TEXT NOT NULL, username TEXT, name TEXT, role TEXT, active INTEGER, data TEXT NOT NULL, updated_at INTEGER, PRIMARY KEY (tn, id))`,
  `CREATE TABLE IF NOT EXISTS notes (tn TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL, date TEXT NOT NULL, text TEXT, updated_at INTEGER, PRIMARY KEY (tn, owner, date))`,
  `CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sess (th TEXT PRIMARY KEY, tn TEXT, uid TEXT, full_at INTEGER, seen_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS ss (th TEXT PRIMARY KEY, t TEXT, tn TEXT, uid TEXT, me TEXT, users TEXT, ten TEXT, plat INTEGER, pin INTEGER, pv INTEGER, seen INTEGER, gas_at INTEGER, rec_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS cfg (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, tn TEXT, uid TEXT, kind TEXT, rid TEXT, fn TEXT, args TEXT, at INTEGER, tries INTEGER DEFAULT 0, done INTEGER DEFAULT 0, err TEXT)`,
  `CREATE INDEX IF NOT EXISTS outbox_pending ON outbox (done, seq)`,
  `CREATE TABLE IF NOT EXISTS sync_log (at INTEGER, tn TEXT, uid TEXT, fn TEXT, ok INTEGER, ms INTEGER, err TEXT)`,
  `CREATE INDEX IF NOT EXISTS items_owner ON items (tn, owner)`,
  `CREATE TABLE IF NOT EXISTS trash (id TEXT PRIMARY KEY, tn TEXT, kind TEXT, rid TEXT, title TEXT, data TEXT, uid TEXT, uname TEXT, priv INTEGER DEFAULT 0, at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS trash_tn ON trash (tn, at)`,
  `CREATE TABLE IF NOT EXISTS ach (tn TEXT NOT NULL DEFAULT '', uid TEXT NOT NULL, k TEXT NOT NULL, data TEXT, at INTEGER, PRIMARY KEY (tn, uid, k))`,
  // v111: الدخول والجلسات والرقم السري وسجل النشاط والمحذوفات نهائياً
  `CREATE TABLE IF NOT EXISTS auth (tn TEXT NOT NULL DEFAULT '', uid TEXT NOT NULL, salt TEXT, hash TEXT, at INTEGER, PRIMARY KEY (tn, uid))`,
  `CREATE TABLE IF NOT EXISTS sess2 (th TEXT PRIMARY KEY, tn TEXT, uid TEXT, exp INTEGER, last INTEGER, pv INTEGER DEFAULT 0, gt TEXT, gt_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS sess2_uid ON sess2 (tn, uid)`,
  `CREATE TABLE IF NOT EXISTS pins (tn TEXT NOT NULL DEFAULT '', uid TEXT NOT NULL, salt TEXT, hash TEXT, PRIMARY KEY (tn, uid))`,
  `CREATE TABLE IF NOT EXISTS audit (tn TEXT, at INTEGER, by TEXT, byName TEXT, action TEXT, target TEXT, details TEXT)`,
  `CREATE INDEX IF NOT EXISTS audit_tn ON audit (tn, at)`,
  `CREATE TABLE IF NOT EXISTS gone (tn TEXT NOT NULL DEFAULT '', kind TEXT, id TEXT, at INTEGER, PRIMARY KEY (tn, kind, id))`,
  `CREATE TABLE IF NOT EXISTS ltry (k TEXT PRIMARY KEY, n INTEGER, until INTEGER)`,
  // v278: أخطاء الأجهزة، اللقطات اليومية الاحتياطية، أرشيف سجلات المشاريع الطويلة
  `CREATE TABLE IF NOT EXISTS cerr (tn TEXT NOT NULL DEFAULT '', h TEXT NOT NULL, uid TEXT, at INTEGER, first_at INTEGER, n INTEGER DEFAULT 1, ver TEXT, msg TEXT, src TEXT, stack TEXT, ua TEXT, page TEXT, PRIMARY KEY (tn, h))`,
  `CREATE INDEX IF NOT EXISTS cerr_at ON cerr (tn, at)`,
  `CREATE TABLE IF NOT EXISTS snap (tn TEXT NOT NULL DEFAULT '', d TEXT NOT NULL, part INTEGER NOT NULL DEFAULT 0, parts INTEGER, at INTEGER, size INTEGER, body TEXT, PRIMARY KEY (tn, d, part))`,
  `CREATE TABLE IF NOT EXISTS parch (tn TEXT NOT NULL DEFAULT '', pid TEXT NOT NULL, f TEXT NOT NULL, h TEXT NOT NULL, at INTEGER, data TEXT, PRIMARY KEY (tn, pid, f, h))`,
];
let ready = false;
const SCHEMA_V = '278'; // v278: أخطاء الأجهزة + اللقطات اليومية + أرشيف السجلات (v123: سجل تحويلات الباك أوفيس العامة)
async function init(db) { if (ready) return; try { const r = await db.prepare("SELECT v FROM cfg WHERE k = 'schema'").first(); if (r && r.v === SCHEMA_V) { ready = true; return; } } catch (e) {}
  await db.batch(SCHEMA.map(q => db.prepare(q))); try { await db.prepare('ALTER TABLE sess2 ADD COLUMN rem INTEGER DEFAULT 0').run(); } catch (e) {} await cfgSet(db, 'schema', SCHEMA_V); ready = true; }
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))); }
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n || 16)));
const rid = () => rnd(8);
async function pbk(salt, pw) { const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pw)), 'PBKDF2', false, ['deriveBits']);
  return 'p1$' + hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(String(salt)), iterations: 100000 }, k, 256)); }
const cfgGet = async (db, k) => { const r = await db.prepare('SELECT v FROM cfg WHERE k = ?').bind(k).first(); return r ? r.v : null; };
const cfgSet = (db, k, v) => db.prepare('INSERT INTO cfg (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v == null ? null : String(v)).run();
const log = (db, tn, uid, fn, ok, ms, err) => db.prepare('INSERT INTO sync_log (at, tn, uid, fn, ok, ms, err) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(Date.now(), tn || '', uid || '', fn, ok ? 1 : 0, ms || 0, err ? String(err).slice(0, 400) : null).run();
class UErr extends Error {}
const ok = (data, ver) => new Response(J({ ok: true, data }), { headers: ver ? Object.assign({}, H, { 'x-yw-ver': String(ver) }) : H });
const fail = m => new Response(J({ ok: false, error: m }), { headers: H });
const bump = async (db, tn) => { const v = Date.now(); await cfgSet(db, 'ver:' + (tn || ''), v); return v; };
const sumCh = rs => (rs || []).reduce((n, r) => n + ((r && r.meta && r.meta.changes) || 0), 0);
const today = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);

// ---------- الكتابة في جداول D1 ----------
const upItem = (db, tn, o, now) => db.prepare(`INSERT INTO items (tn, id, owner, space, due, done, title, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tn, id) DO UPDATE SET owner = excluded.owner, space = excluded.space, due = excluded.due, done = excluded.done, title = excluded.title, data = excluded.data, updated_at = excluded.updated_at WHERE items.data IS NOT excluded.data`)
  .bind(tn, String(o.id), o.owner || '', o.space || '', o.due || '', o.done ? 1 : 0, String(o.title || '').slice(0, 300), J(o), now);
const insItem = (db, tn, o, now) => db.prepare(`INSERT OR IGNORE INTO items (tn, id, owner, space, due, done, title, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(tn, String(o.id), o.owner || '', o.space || '', o.due || '', o.done ? 1 : 0, String(o.title || '').slice(0, 300), J(o), now);
const upProj = (db, tn, p, now) => db.prepare(`INSERT INTO projects (tn, id, name, status, space, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tn, id) DO UPDATE SET name = excluded.name, status = excluded.status, space = excluded.space, data = excluded.data, updated_at = excluded.updated_at WHERE projects.data IS NOT excluded.data`)
  .bind(tn, String(p.id), p.name || '', p.status || '', p.space || '', J(p), now);
const upCont = (db, tn, c, now) => db.prepare(`INSERT INTO contacts (tn, id, name, cat, space, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tn, id) DO UPDATE SET name = excluded.name, cat = excluded.cat, space = excluded.space, data = excluded.data, updated_at = excluded.updated_at WHERE contacts.data IS NOT excluded.data`)
  .bind(tn, String(c.id), c.name || '', c.cat || '', c.space || '', J(c), now);
const upNote = (db, tn, uid, d, x, now) => db.prepare(`INSERT INTO notes (tn, owner, date, text, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tn, owner, date) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at WHERE notes.text IS NOT excluded.text`).bind(tn, uid || '', d, String(x ?? ''), now);
const upUser = (db, tn, u, now) => db.prepare(`INSERT INTO users (tn, id, username, name, role, active, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tn, id) DO UPDATE SET username = excluded.username, name = excluded.name, role = excluded.role, active = excluded.active, data = excluded.data, updated_at = excluded.updated_at WHERE users.data IS NOT excluded.data`)
  .bind(tn, u.id, u.username || '', u.name || '', u.role || '', u.active === false ? 0 : 1, J(u), now);
const DEL = { item: 'items', project: 'projects', contact: 'contacts' };
const rowsOf = async (db, table, tn) => (await db.prepare(`SELECT data FROM ${table} WHERE tn = ?`).bind(tn).all()).results.map(x => JSON.parse(x.data));
async function batchAll(db, B) { let ch = 0; for (let i = 0; i < B.length; i += 90) ch += sumCh(await db.batch(B.slice(i, i + 90))); return ch; }

// ---------- الأدوار والصلاحيات (منقولة حرفياً من خادم Google) ----------
const PERMS = ['team', 'assign', 'transfer', 'approve', 'projects', 'projectsEdit', 'stepsEdit', 'finance', 'users', 'audit'];
const PDEF = { ceo: { team: 1, assign: 1, transfer: 1, approve: 1, projects: 1, projectsEdit: 1, stepsEdit: 1, finance: 1, users: 1, audit: 1 }, branch: { team: 1, assign: 1, transfer: 1, approve: 1, projects: 1, projectsEdit: 1, stepsEdit: 1, finance: 1, users: 1, audit: 1 },
  admin: { team: 1, assign: 1, transfer: 1, approve: 1, projects: 1, projectsEdit: 1, stepsEdit: 1, finance: 1, users: 0, audit: 0 }, member: { transfer: 1 } };
const ROLES = ['member', 'admin', 'branch', 'ceo', 'owner'];
const rank = r => Math.max(0, ROLES.indexOf(r));
const cleanRole = r => ROLES.includes(r) ? r : 'member';
const rawP = u => u.rawPerms || u.perms || {};
function eff(u) { const o = {}; PERMS.forEach(k => o[k] = u.role === 'owner' ? true : (rawP(u)[k] !== undefined ? !!rawP(u)[k] : !!(PDEF[u.role] || PDEF.member)[k])); return o; }
const can = (u, k) => !!eff(u)[k];
const need = (u, k) => { if (!can(u, k)) throw new UErr('ليس لديك صلاحية لهذه العملية'); };
function inScope(v, x) { if (!x) return v.role === 'owner' || v.role === 'ceo'; if (v.id === x.id || v.role === 'owner' || v.role === 'ceo') return true; const vo = v.org || {}, xo = x.org || {};
  if (v.role === 'branch') return !vo.branch || xo.branch === vo.branch; return (!vo.branch || xo.branch === vo.branch) && (!vo.dept || xo.dept === vo.dept); }
function seeScope(v, x) { if (!x) return v.role === 'owner' || v.role === 'ceo'; if (v.id === x.id || v.role === 'owner') return true; if (x.role === 'owner') return false; if (v.role === 'ceo') return true; if (rank(x.role) >= rank(v.role)) return false; return inScope(v, x); }
const canManage = (v, x) => { if (!x || x.role === 'owner') return false; if (v.role === 'owner') return true; return can(v, 'users') && rank(x.role) < rank(v.role) && inScope(v, x); };
const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: u.active !== false, email: u.email || '', phone: u.phone || '', prefs: u.prefs || {}, perms: eff(u), rawPerms: rawP(u), org: u.org || {} });
function usersFor(u, US) { const full = can(u, 'team') || can(u, 'users');
  return US.map(x => full && inScope(u, x) ? Object.assign(pub(x), { sc: true, mg: canManage(u, x) }) : { id: x.id, name: x.name, role: x.role, active: x.active !== false, org: x.org || {}, phone: x.phone || '', prefs: { notify: (x.prefs || {}).notify || 'email' }, sc: x.id === u.id }); }
// صلاحيات الصفحات الإضافية (v110) — تُفرض هنا على الخادم أيضاً
const XPDEF = { ceo: { clients: 1, brk: 1, mat: 1, del: 1, trash: 1, achTeam: 1 }, branch: { clients: 1, brk: 1, mat: 1, del: 1, trash: 1, achTeam: 1 }, admin: { clients: 1, brk: 0, mat: 1, del: 1, trash: 1, achTeam: 1 }, member: { clients: 0, brk: 0, mat: 1, del: 1, trash: 1, achTeam: 0 } };
const xcan = (X, u, k) => u.role === 'owner' || ((X[u.id] || {})[k] !== undefined ? !!(X[u.id] || {})[k] : !!(XPDEF[u.role] || XPDEF.member)[k]);
const FINK = ['price', 'agreed', 'claims', 'expenses', 'adds', 'hourCost', 'visitFee', 'qRevs', 'hourTarget'];
function stripFin(p) { const o = JSON.parse(J(p)); FINK.forEach(k => delete o[k]); if (Array.isArray(o.visits)) o.visits.forEach(v => { delete v.fee; delete v.paid; delete v.paidDate; }); if (Array.isArray(o.phases)) o.phases.forEach(x => { delete x.amount; }); o._nofin = true; return o; }
function keepFin(p, old) { FINK.forEach(k=>{if(old[k]!==undefined)p[k]=old[k];else delete p[k]});for(const [key,fields] of [['visits',['fee','paid','paidDate']],['phases',['amount']]])if(Array.isArray(p[key]))p[key].forEach((v,i)=>{const o=v.id?(old[key]||[]).find(x=>x.id===v.id):(old[key]||[])[i];fields.forEach(k=>{if(o&&o[k]!==undefined)v[k]=o[k];else delete v[k]})});delete p._nofin;}
const wfReq = o => (o && o.wf && o.wf.req) || null;

// ---------- المستخدم الحالي والجلسة ----------
async function usersOf(db, tn) { return (await rowsOf(db, 'users', tn)).map(u => Object.assign(u, { active: u.active !== false })); }
async function tenOf(db, tn) { if (!tn) return null; const r = await db.prepare('SELECT data FROM tenants WHERE id = ?').bind(tn).first(); return r ? JSON.parse(r.data || 'null') : null; }
function tenState(t) { if (!t) return 'active'; if (t.state === 'suspended') return 'suspended'; if (t.state === 'active' && !t.paidUntil) return 'active'; const end = t.state === 'active' ? t.paidUntil : t.trialEnd; return end && end < today() ? 'expired' : 'ok'; }
async function ctxOf(db, th) { if (!th) return null;
  // v259: الجلسة وكل بيانات السياق في رحلة واحدة إلى قاعدة البيانات (كانت رحلتين متتاليتين)
  const SQ = "(SELECT COALESCE(tn, '') FROM sess2 WHERE th = ?)", SU = '(SELECT uid FROM sess2 WHERE th = ?)', NMP = "'nm:' || " + SQ + " || ':'";
  const [rS, rU, rT, rP, rX, rN, rNm] = await db.batch([db.prepare('SELECT * FROM sess2 WHERE th = ?').bind(th), db.prepare('SELECT data FROM users WHERE tn = ' + SQ).bind(th), db.prepare('SELECT data FROM tenants WHERE id = ' + SQ).bind(th), db.prepare('SELECT 1 x FROM pins WHERE tn = ' + SQ + ' AND uid = ' + SU).bind(th, th), db.prepare("SELECT v FROM cfg WHERE k = 'xp:' || " + SQ).bind(th), db.prepare("SELECT v FROM cfg WHERE k = 'native:' || " + SQ).bind(th), db.prepare('SELECT k, v FROM cfg WHERE substr(k, 1, length(' + NMP + ')) = ' + NMP).bind(th, th)]);
  const s = ((rS && rS.results) || [])[0]; if (!s) return null;
  const now = Date.now(); if (s.exp < now) { await db.prepare('DELETE FROM sess2 WHERE th = ?').bind(th).run(); throw new UErr('انتهت الجلسة — سجّل الدخول مرة أخرى'); }
  if (!s.rem && s.last && now - s.last > IDLE) { await db.prepare('DELETE FROM sess2 WHERE th = ?').bind(th).run(); throw new UErr('انتهت الجلسة — أُغلقت بعد 30 دقيقة دون نشاط'); }
  if (!s.last || now - s.last > 300000) await db.prepare('UPDATE sess2 SET last = ? WHERE th = ?').bind(now, th).run();
  const tn = s.tn || '';
  const rs = r => (r && r.results) || [], US = rs(rU).map(x => JSON.parse(x.data)).map(u => Object.assign(u, { active: u.active !== false })), u = US.find(x => x.id === s.uid); if (!u || u.active === false) throw new UErr('الحساب غير مفعّل');
  { const pre = 'nm:' + tn + ':', NM = {}; rs(rNm).forEach(r => { if (r.v) NM[r.k.slice(pre.length)] = r.v; }); US.forEach(x => { if (NM[x.id]) x.name = NM[x.id]; }); } // v173: الاسم الظاهر (Cloudflare)
  const ten = tn && rs(rT)[0] ? JSON.parse(rs(rT)[0].data || 'null') : null, st = tn ? tenState(ten) : 'active'; if (st === 'suspended') throw new UErr('حساب الشركة غير مفعّل حالياً — تواصل مع إدارة يومي');
  const pin = rs(rP)[0], xv = rs(rX)[0], nv = rs(rN)[0];
  return { s, th, tn, u, US, ten, ro: st === 'expired', po: !pin || (s.pv && s.pv > now), pin: !!pin, X: JSON.parse((xv && xv.v) || '{}'), native: !nv || nv.v !== '0' }; }
const byId = (C, id) => C.US.find(x => x.id === id);
async function audit(db, C, action, target, details) { try { await db.prepare('INSERT INTO audit (tn, at, by, byName, action, target, details) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(C.tn, Date.now(), C.u.id, C.u.name || '', String(action), String(target || '').slice(0, 200), String(details || '').slice(0, 500)).run(); } catch (e) {} }
const nativeOn = async (db, tn) => (await cfgGet(db, 'native:' + (tn || ''))) !== '0';

// ---------- الاتصال بخادم Google (نسخة احتياطية + خدماته فقط) ----------
async function gasCall(env, t, fn, args) { const r = await fetch(env.GAS_URL || GAS, { method: 'POST', body: J({ t, fn, args }), redirect: 'follow', headers: { 'content-type': 'text/plain;charset=utf-8' } });
  const x = await r.text(); if (!r.ok || x.charAt(0) !== '{') throw new Error('net:' + r.status); return JSON.parse(x); }
async function gasOpen(env, fn, args) { return gasCall(env, '', fn, args); }
async function enqueue(db, C, kind, rid, fn, args) { await db.prepare('INSERT INTO outbox (tn, uid, kind, rid, fn, args, at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(C.tn, C.u.id, kind, String(rid || ''), fn, J(args), Date.now()).run(); }
async function gtFor(db, tn, uid) { const r = await db.prepare('SELECT gt FROM sess2 WHERE tn = ? AND uid = ? AND gt IS NOT NULL AND gt != \'\' ORDER BY gt_at DESC LIMIT 1').bind(tn || '', uid).first(); return r ? r.gt : null; }
async function drain(env, budgetMs) {
  const db = env.DB, t0 = Date.now(), now = Date.now();
  const lk = await db.prepare(`INSERT INTO cfg (k, v) VALUES ('drain', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(cfg.v AS INTEGER) < ?`).bind(String(now + 60000), now).run();
  if (!lk.meta || !lk.meta.changes) return;
  try {
    const cleanedAt = Number(await cfgGet(db, 'cleanup:last') || 0);
    if (cleanedAt < now - 864e5) { await db.batch([
      db.prepare('DELETE FROM outbox WHERE done = 1 AND at < ?').bind(now - 30 * 864e5),
      db.prepare('DELETE FROM sync_log WHERE at < ?').bind(now - 90 * 864e5)
    ]); await cfgSet(db, 'cleanup:last', now); }
    let minSeq = 0; const skip = new Set();
    while (Date.now() - t0 < (budgetMs || 20000)) {
      const o = await db.prepare('SELECT * FROM outbox WHERE done = 0 AND seq > ? ORDER BY seq LIMIT 1').bind(minSeq).first(); if (!o) break;
      if (skip.has(o.tn + '|' + o.uid)) { minSeq = o.seq; continue; }
      const newer = await db.prepare('SELECT seq FROM outbox WHERE done = 0 AND tn = ? AND kind = ? AND rid = ? AND seq > ? LIMIT 1').bind(o.tn || '', o.kind, o.rid, o.seq).first();
      if (newer && ['item','project','contact','note','mat'].includes(o.kind)) { await db.prepare('UPDATE outbox SET done = 1, err = NULL WHERE seq = ?').bind(o.seq).run(); continue; }
      const gt = await gtFor(db, o.tn, o.uid);
      if (!gt) { await db.prepare('UPDATE outbox SET tries = tries + 1, err = ? WHERE seq = ?').bind('بانتظار دخول المستخدم لتحديث النسخة الاحتياطية في Google', o.seq).run(); skip.add(o.tn + '|' + o.uid); minSeq = o.seq; continue; }
      let r; try { r = await gasCall(env, gt, o.fn, JSON.parse(o.args)); }
      catch (e) { await db.prepare('UPDATE outbox SET tries = tries + 1, err = ? WHERE seq = ?').bind(String(e.message || e).slice(0, 300), o.seq).run(); break; }
      if (!r.ok && /سجّل الدخول|انتهت الجلسة|غير مفعّل/.test(r.error || '')) { await db.prepare('UPDATE sess2 SET gt = NULL WHERE gt = ?').bind(gt).run(); await db.prepare('UPDATE outbox SET tries = tries + 1, err = ? WHERE seq = ?').bind(r.error, o.seq).run(); continue; }
      // v155 preserve failed sync, continue other accounts without losing work.
      if(!r.ok){ await db.prepare('UPDATE outbox SET tries = tries + 1, err = ? WHERE seq = ?').bind(String(r.error||'تعذر الإرسال').slice(0,300),o.seq).run();skip.add(o.tn+'|'+o.uid);minSeq=o.seq;continue; }
      const B = [db.prepare('UPDATE outbox SET done = 1, tries = tries + 1, args = CASE WHEN fn IN (\'addUser\', \'updateUser\', \'setPrivPin\') THEN \'[]\' ELSE args END, err = ? WHERE seq = ?').bind(r.ok ? null : String(r.error || '').slice(0, 300), o.seq), db.prepare('UPDATE sess2 SET gt_at = ? WHERE gt = ?').bind(Date.now(), gt)];
      if (r.ok && o.fn === 'saveItem' && r.data && (r.data.calId || r.data.todo)) { const row = await db.prepare('SELECT data FROM items WHERE tn = ? AND id = ?').bind(o.tn || '', o.rid).first();
        if (row) { const x = JSON.parse(row.data); if ((r.data.calId || '') !== (x.calId || '') || (r.data.todo || '') !== (x.todo || '')) { x.calId = r.data.calId || x.calId || ''; if (r.data.todo) x.todo = r.data.todo; B.push(upItem(db, o.tn || '', x, Date.now())); } } }
      if (!r.ok) B.push(db.prepare('INSERT INTO sync_log (at, tn, uid, fn, ok, ms, err) VALUES (?, ?, ?, ?, 0, 0, ?)').bind(Date.now(), o.tn || '', o.uid, 'backup:' + o.fn, String(r.error || '').slice(0, 300)));
      await db.batch(B);
    }
  } finally { await cfgSet(db, 'drain', '0'); }
}
// استيراد كامل من Google (يُستخدم عند أول دخول لكل مساحة، ولمرة واحدة) — لا يكتب فوق ما ينتظر الإرسال
async function importFrom(db, tn, d, uid, full) { const now = Date.now(), pend = new Set((await db.prepare('SELECT kind, rid FROM outbox WHERE done = 0 AND tn = ?').bind(tn).all()).results.map(x => x.kind + ':' + x.rid));
  const gone = new Set((await db.prepare('SELECT kind, id FROM gone WHERE tn = ?').bind(tn).all()).results.map(x => x.kind + ':' + x.id)); const B = [];
  const ok2 = (k, id) => !pend.has(k + ':' + id) && !gone.has(k + ':' + id);
  (d.items || []).forEach(o => { if (o && o.id && ok2('item', o.id)) B.push(full ? upItem(db, tn, o, now) : insItem(db, tn, o, now)); });
  (d.projects || []).filter(p => p && p.id && !p._nofin).forEach(p => { if (ok2('project', p.id)) B.push(full ? upProj(db, tn, p, now) : db.prepare('INSERT OR IGNORE INTO projects (tn, id, name, status, space, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(tn, String(p.id), p.name || '', p.status || '', p.space || '', J(p), now)); });
  (d.contacts || []).forEach(c => { if (c && c.id && ok2('contact', c.id)) B.push(full ? upCont(db, tn, c, now) : db.prepare('INSERT OR IGNORE INTO contacts (tn, id, name, cat, space, data, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(tn, String(c.id), c.name || '', c.cat || '', c.space || '', J(c), now)); });
  (d.users || []).filter(u => u && u.id && u.username !== undefined).forEach(u => B.push(upUser(db, tn, u, now)));
  if (d.me && d.me.id) B.push(upUser(db, tn, d.me, now));
  Object.entries(d.notes || {}).forEach(([k, x]) => B.push(upNote(db, tn, uid, k, x, now)));
  if (d.ten && d.ten.id) B.push(db.prepare('INSERT INTO tenants (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').bind(d.ten.id, J(d.ten), now));
  const ch = await batchAll(db, B); if (ch) await bump(db, tn); }
// مطابقة دورية: تلتقط فقط ما يُنشأ في Google من الخدمات (البريد الوارد، To Do، منصة التأهيلات) ولا تحذف ولا تكتب فوق بيانات Cloudflare
async function reconcile(env, C) { const db = env.DB; const gt = await gtFor(db, C.tn, C.u.id); if (!gt) return;
  await drain(env, 15000); let r; try { r = await gasCall(env, gt, 'getAll', []); } catch (e) { return; } if (!r.ok) return; const d = r.data, tn = C.tn, now = Date.now();
  const pend = new Set((await db.prepare('SELECT kind, rid FROM outbox WHERE done = 0 AND tn = ?').bind(tn).all()).results.map(x => x.kind + ':' + x.rid));
  const gone = new Set((await db.prepare("SELECT id FROM gone WHERE tn = ? AND kind = 'item'").bind(tn).all()).results.map(x => x.id));
  const have = new Map((await db.prepare('SELECT id, data FROM items WHERE tn = ?').bind(tn).all()).results.map(x => [x.id, x.data])); const B = [];
  (d.items || []).forEach(o => { if (!o || !o.id || (o.space==='p'&&o.owner!==C.u.id) || (o.owner!==C.u.id&&o.assignedBy!==C.u.id&&!(can(C.u,'team')&&seeScope(C.u,byId(C,o.owner)))) || pend.has('item:' + o.id) || gone.has(o.id)) return; const cur = have.get(String(o.id));
    if (!cur) { B.push(upItem(db, tn, o, now)); return; } const x = JSON.parse(cur); let ch = false;
    if(o.todo&&Number(o.todoSyncedAt||0)>Number(x.todoSyncedAt||0)){['title','due','priority','todoSyncedAt'].forEach(k=>{x[k]=o[k]});ch=true;}
    if (o.todo && !o.done && x.done && Number(o.todoSyncedAt || 0) > Number(x.doneAt || 0)) { x.done = false; x.doneAt = null; x.note = o.note || x.note; ch = true; } // v177: أُعيد فتحها في To Do
    if (o.todo && o.done && !x.done && /حُذفت من Microsoft To Do/.test(String(o.note || ''))) { x.note = o.note; } // v177: ملاحظة الحذف من To Do
    if (o.done && !x.done && (x.todo || o.todo)) { x.done = true; x.doneAt = o.doneAt || now; ch = true; }
    ['calId', 'todo'].forEach(k => { if (o[k] && o[k] !== x[k]) { x[k] = o[k]; ch = true; } }); if (ch) B.push(upItem(db, tn, x, now)); });
  // v117: لا نعلن «تغيير» للأجهزة إلا إذا تغيّرت مهمة فعلاً (المستخدمون والمشترك يُحدَّثون بصمت)
  const B2 = []; (d.users || []).filter(u => u && u.id && u.username !== undefined).forEach(u => B2.push(upUser(db, tn, u, now)));
  if (d.ten && d.ten.id) B2.push(db.prepare('INSERT INTO tenants (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').bind(d.ten.id, J(d.ten), now));
  const chI = await batchAll(db, B), chUsers=B2.length?await batchAll(db,B2):0; if (chI||chUsers) await bump(db, tn); await log(db, tn, C.u.id, 'reconcile', 1, 0, null); }

// ---------- الدخول ----------
async function throttle(db, k, limit = MAXTRY) { const r = await db.prepare('SELECT n, until FROM ltry WHERE k = ?').bind(k).first(); if (r && r.until > Date.now() && r.n >= limit) throw new UErr('تم إيقاف المحاولات مؤقتاً بسبب محاولات خاطئة كثيرة — حاول بعد 15 دقيقة'); return r && r.until > Date.now() ? r.n : 0; }
async function failTry(db, k, n, limit = MAXTRY) { await db.prepare('INSERT INTO ltry (k, n, until) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n, until = excluded.until').bind(k, n + 1, Date.now() + 15 * 60000).run(); const left = limit - n - 1;
  return 'بيانات الدخول أو كلمة المرور غير صحيحة' + (left <= 0 ? ' — أُوقفت المحاولات لمدة 15 دقيقة' : left <= 2 ? ' — باقي ' + left + ' محاولات' : ''); }
function normPhone(p) { let d = String(p || '').replace(/[^0-9+]/g, ''); if (!d) return ''; if (d[0] === '+') d = d.slice(1); else if (d.startsWith('00')) d = d.slice(2); else if (/^05\d{8}$/.test(d)) d = '966' + d.slice(1); else if (/^5\d{8}$/.test(d)) d = '966' + d; else if (/^01\d{9}$/.test(d)) d = '20' + d.slice(1); return d.replace(/\D/g, ''); }
async function findUser(db, ident) { const lo = String(ident || '').trim().toLowerCase(); if (!lo) return null; const all = (await db.prepare('SELECT tn, data FROM users').all()).results.map(r => Object.assign(JSON.parse(r.data), { _tn: r.tn || '' }));
  let m = all.filter(x => String(x.username || '').toLowerCase() === lo); if (m.length === 1) return m[0];
  if (lo.includes('@')) { m = all.filter(x => String(x.email || '').toLowerCase() === lo); return m.length === 1 ? m[0] : null; }
  const ph = normPhone(lo); if (ph.length >= 8) { m = all.filter(x => String(x.phone || '') === ph); return m.length === 1 ? m[0] : null; } return null; }
async function newSess(db, tn, uid, gt) { const t = rnd(24), th = await sha('yw|' + t), now = Date.now();
  await db.prepare('INSERT INTO sess2 (th, tn, uid, exp, last, pv, gt, gt_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)').bind(th, tn || '', uid, now + SESSION_DAYS * 864e5, now, gt || null, gt ? now : null).run();
  await db.prepare('DELETE FROM sess2 WHERE exp < ?').bind(now).run(); return t; }
async function setAuth(db, tn, uid, pw) { const salt = rnd(16); await db.prepare('INSERT INTO auth (tn, uid, salt, hash, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tn, uid) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, at = excluded.at').bind(tn || '', uid, salt, await pbk(salt, pw), Date.now()).run(); }
// نتيجة دخول ناجح من Google (أول مرة لكل مستخدم، أو التسجيل/الاستعادة): نستورد بياناته ونبدأ جلسة Cloudflare
async function adoptGoogle(env, res, pw) { const db = env.DB, gt = res.token; const g = await gasCall(env, gt, 'getAll', []); if (!g.ok) throw new UErr(g.error || 'تعذّر تحميل البيانات');
  const d = g.data, tn = (d.ten && d.ten.id) || '', uid = d.me.id; const cut = (await cfgGet(db, 'cut:' + tn)) || (await cfgGet(db, 'native:' + tn)) === '1'; await importFrom(db, tn, d, uid, !cut); if (!cut) await cfgSet(db, 'cut:' + tn, Date.now());
  if (pw) await setAuth(db, tn, uid, pw); if (d.plat) await cfgSet(db, 'plat:' + uid, '1'); const t = await newSess(db, tn, uid, gt); return { token: t, user: pub(d.me) }; }
async function login(env, ident, pw, waitUntil, ip) { const db = env.DB, ipHash = await sha(String(ip || 'unknown').slice(0, 80)), idHash = await sha(String(ident || '').trim().toLowerCase()), k = 'lf:' + idHash + ':' + ipHash, ik = 'li:' + ipHash, n = await throttle(db, k), ni = await throttle(db, ik, 40);
  const badTry = async () => { const msg = await failTry(db, k, n); await failTry(db, ik, ni, 40); return msg; };
  const u = await findUser(db, ident); const a = u ? await db.prepare('SELECT salt, hash FROM auth WHERE tn = ? AND uid = ?').bind(u._tn, u.id).first() : null;
  if (u && a) { if ((await pbk(a.salt, pw)) !== a.hash) throw new UErr(await badTry()); if (u.active === false) throw new UErr('الحساب غير مفعّل — تواصل مع المدير');
    const ten = await tenOf(db, u._tn); if (u._tn && tenState(ten) === 'suspended') throw new UErr('حساب الشركة موقوف حالياً — تواصل مع إدارة يومي');
    await db.batch([db.prepare('DELETE FROM ltry WHERE k = ?').bind(k), db.prepare('DELETE FROM ltry WHERE k = ?').bind(ik)]); const t = await newSess(db, u._tn, u.id, null), th = await sha('yw|' + t);
    // جلسة Google في الخلفية: تُستخدم فقط لإرسال النسخة الاحتياطية وخدمات Google (التقويم، Drive…)
    waitUntil((async () => { try { const g = await gasOpen(env, 'login', [ident, pw]); if (g.ok && g.data && g.data.token) await db.prepare('UPDATE sess2 SET gt = ?, gt_at = ? WHERE th = ?').bind(g.data.token, Date.now(), th).run(); await drain(env, 20000); } catch (e) {} })());
    return { token: t, user: pub(u) }; }
  const g = await gasOpen(env, 'login', [ident, pw]); if (!g.ok) { if (/غير صحيحة/.test(g.error || '')) throw new UErr(await badTry()); throw new UErr(g.error || 'تعذّر الدخول'); }
  await db.batch([db.prepare('DELETE FROM ltry WHERE k = ?').bind(k), db.prepare('DELETE FROM ltry WHERE k = ?').bind(ik)]); return adoptGoogle(env, g.data, pw); }

// ---------- العمليات الأصلية ----------
async function nGetAll(env, C, since) { const db = env.DB, u = C.u, tn = C.tn, po = C.po, B = Object.fromEntries(C.US.map(x => [x.id, x])), now = Date.now(), RAW = {};
  // v259: كل القراءات في رحلة واحدة إلى قاعدة البيانات (كانت 4–5 رحلات متتالية)
  const TB = ['items', 'projects', 'contacts'], Q = TB.map(t => since ? db.prepare(`SELECT data FROM ${t} WHERE tn = ? AND updated_at > ?`).bind(tn, since) : db.prepare(`SELECT data FROM ${t} WHERE tn = ?`).bind(tn));
  Q.push(since ? db.prepare('SELECT date, text FROM notes WHERE tn = ? AND owner = ? AND updated_at > ?').bind(tn, u.id, since) : db.prepare('SELECT date, text FROM notes WHERE tn = ? AND owner = ?').bind(tn, u.id));
  if (since) Q.push(db.prepare('SELECT kind, id FROM gone WHERE tn = ? AND at > ?').bind(tn, since));
  const QR = (await db.batch(Q)).map(r => (r && r.results) || []), PRE = {}; TB.forEach((t, i) => { PRE[t] = QR[i].map(x => JSON.parse(x.data)); });
  const RW = async t => { const L = PRE[t]; RAW[t] = L; return L; };
  const mineRel = x => x.owner === u.id || x.assignedBy === u.id || (wfReq(x) && wfReq(x).ap === u.id);
  let items = (await RW('items')).filter(x => (x.space !== 'p' || (x.owner === u.id && po)) && (!x.pv || x.owner === u.id));
  items = can(u, 'team') ? items.filter(x => mineRel(x) || seeScope(u, B[x.owner])) : items.filter(mineRel);
  const notes = {}; QR[3].forEach(r => notes[r.date] = r.text || '');
  const fin = can(u, 'finance');
  const projects = (await RW('projects')).filter(p => p.space === 'p' ? (p.createdBy === u.id && po) : (can(u, 'projects') || (Array.isArray(p.team) && p.team.includes(u.id)))).map(p => p.space === 'p' || fin ? p : stripFin(p));
  const cOK = can(u, 'projects') && xcan(C.X, u, 'clients'), bOK = xcan(C.X, u, 'brk');
  const contacts = (await RW('contacts')).filter(c => c.space === 'p' ? (c.createdBy === u.id && po) : (cOK || (bOK && can(u, 'projects') && c.cat === 'contractor'))).map(c => c.space === 'p' || bOK ? c : Object.assign({}, c, { refs: [] }));
  const plat = !tn && u.role === 'owner';
  const out = { me: pub(u), users: usersFor(u, C.US), items, notes, projects, contacts, priv: { pin: C.pin, open: po }, ten: C.ten ? Object.assign({}, C.ten, { ro: C.ro }) : null, plat, cf: 1, v3: 1, now };
  if (since) { // v122: مزامنة جزئية — ما تغيّر فقط + ما حُذف أو لم يعد مرئياً لهذا المستخدم
    const vis = (L, V) => { const k = new Set(V.map(x => x.id)); return L.filter(x => !k.has(x.id)).map(x => x.id); };
    const drop = { item: vis(RAW.items || [], items), project: vis(RAW.projects || [], projects), contact: vis(RAW.contacts || [], contacts) };
    QR[4].forEach(g => { if (drop[g.kind]) drop[g.kind].push(g.id); });
    out.delta = 1; out.drop = drop; }
  return out; }
// v287: دمج آمن للحفظ — كل جهاز يرسل ما غيّره فقط (c) وقيمته السابقة عنده (p)، ويُطبَّق على أحدث نسخة في الخادم.
// فلا يستطيع جهاز يحمل نسخة قديمة أن يمسح ما لم يغيّره المستخدم بيده. وعند تعديل الحقل نفسه من جهازين: القوائم تُدمج بنداً بنداً، وغيرها يُعتمد الأحدث وتُحفظ النسخة الأخرى في سلة المحذوفات.
const META287 = new Set(['id', 'updatedAt', 'updatedBy', 'createdBy', '_chg', '_s287', '_at', '_by', '_off', '_nofin', '__proto__', 'constructor', 'prototype']);
const empty287 = v => v == null || v === '' || v === false || v === 0 || (typeof v === 'object' && !Object.keys(v).length);
const isObj287 = x => !!x && typeof x === 'object' && !Array.isArray(x);
function keyer287(L) { const all = [].concat(...L); if (!all.length) return x => J(x);
  if (all.every(x => !isObj287(x))) return x => J(x);
  for (const f of ['id', 'name', 'phase']) { if (all.every(x => isObj287(x) && x[f] != null && String(x[f]).trim()) && L.every(A => new Set(A.map(x => String(x[f]))).size === A.length)) return x => String(x[f]); }
  return null; }
function arr287(prev, mine, cur, append) { const key = append ? (x => (isObj287(x) && x.id) ? 'i' + x.id : J(x)) : keyer287([prev, mine, cur]); if (!key) return null;
  const mp = L => { const m = new Map(); L.forEach(x => { const k = key(x); if (!m.has(k)) m.set(k, x); }); return m; }; const P = mp(prev), N = mp(mine), C = mp(cur), out = [];
  for (const [k, m] of N) { const p = P.get(k), c = C.get(k);
    if (c === undefined) { if (p !== undefined && J(p) === J(m)) continue; out.push(m); continue; } // حذفه جهاز آخر ولم أعدّله
    if (J(c) === J(m) || (p !== undefined && J(c) === J(p))) { out.push(m); continue; }
    if (p !== undefined && J(m) === J(p)) { out.push(c); continue; }
    if (isObj287(m) && isObj287(c)) { const o = Object.assign({}, c), b = isObj287(p) ? p : {}; new Set([...Object.keys(m), ...Object.keys(b)]).forEach(f => { if (J(m[f]) !== J(b[f])) { if (f in m) o[f] = m[f]; else delete o[f]; } }); out.push(o); } else out.push(m); }
  for (const [k, c] of C) { if (N.has(k)) continue; const p = P.get(k); if (p === undefined || J(p) !== J(c)) out.push(c); } // أضافه أو عدّله جهاز آخر
  if (append && out.every(isObj287)) out.sort((x, y) => String(x.date || '').localeCompare(String(y.date || '')));
  return out; }
function merge287(old, inc, s, seen) { const T = seen || old, m = JSON.parse(J(old)), conf = [], pv = isObj287(s.p) ? s.p : {};
  const keys = (Array.isArray(s.c) ? s.c : []).filter(k => typeof k === 'string' && !META287.has(k));
  for (const k of keys) { const mine = inc[k], prev = pv[k], cur = T[k]; if (J(mine) === J(cur)) continue;
    if (prev === undefined && cur !== undefined && !empty287(cur) && empty287(mine)) continue; // قيمة فارغة أضافها البرنامج تلقائياً وليست تعديلاً من المستخدم
    const put = v => { if (v === undefined) delete m[k]; else m[k] = v; };
    if (J(cur) === J(prev)) { put(mine); continue; }
    const a = Array.isArray(cur) && Array.isArray(mine) && (prev == null || Array.isArray(prev)) ? arr287(prev || [], mine, cur, APPEND275.has(k)) : null;
    if (a) m[k] = a; else { put(mine); conf.push(k); } }
  return { m, conf }; }
const differs287 = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].some(k => !META287.has(k) && J(a[k]) !== J(b[k]));
async function keep287(db, C, kind, o, why, uid) { await db.prepare('INSERT INTO trash (id, tn, kind, rid, title, data, uid, uname, priv, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), C.tn, kind, String(o.id), (why + ' — ' + (o.title || o.name || '')).slice(0, 200), J(o), uid === undefined ? C.u.id : uid, C.u.name || '', o.space === 'p' ? 1 : 0, Date.now()).run(); }
const take287 = o => { const s = o && isObj287(o._s287) ? o._s287 : null; if (o) delete o._s287; return s && !s.n && Array.isArray(s.c) ? s : null; };

async function nSaveItem(env, C, obj) { const db = env.DB, u = C.u, tn = C.tn; if (!obj || !obj.id) throw new UErr('بيانات غير صالحة'); let ev = null; const s287 = take287(obj); let mg287 = null;
  const row = await db.prepare('SELECT data FROM items WHERE tn = ? AND id = ?').bind(tn, String(obj.id)).first(), old = row ? JSON.parse(row.data) : null;
  if (old && old.space === 'p' && old.owner !== u.id) throw new UErr('غير مسموح');
  if (old && s287) { const off = obj._off; mg287 = merge287(old, obj, s287); mg287.diff = differs287(mg287.m, obj); obj = mg287.m; if (off) obj._off = off; } // v287
  const ow0 = old ? old.owner : '';
  /* v154 private move guard */ if(old&&obj.space==='p'&&old.space!=='p'&&(old.owner!==u.id||old.assignedBy||old.wf?.strict||wfReq(old)))throw new UErr('التكليف الوظيفي لا ينقل لمساحة خاصة؛ راجع مصدر التكليف');
  const canAp = o => { if (!o) return false; if (u.role === 'owner') return true; if (o.assignedBy && o.assignedBy === u.id) return true; const r = wfReq(o); if (r && r.ap === u.id) return true; return can(u, 'approve') && o.owner !== u.id && seeScope(u, byId(C, o.owner)); };
  const approverFor = o => { const ab = o.assignedBy && byId(C, o.assignedBy); if (ab && ab.active !== false) return ab.id; const ow = byId(C, o.owner) || {}; const L = C.US.filter(a => a.active !== false && a.id !== o.owner && (a.role === 'owner' || can(a, 'approve')) && seeScope(a, ow)).sort((a, b) => rank(a.role) - rank(b.role)); return L.length ? L[0].id : ''; };
  if (obj.space === 'p' || (old && old.space === 'p')) { if (!C.po) throw new UErr('أعمالك الخاصة مقفلة — افتحها بالرقم السري أولاً'); obj.space = 'p'; obj.owner = u.id; obj.assignedBy = ''; }
  else if (!old) { if (!obj.owner) obj.owner = u.id;
    if (obj.owner !== u.id) { need(u, 'assign'); if (!inScope(u, byId(C, obj.owner))) throw new UErr('هذا الموظف خارج فرعك/قسمك'); obj.assignedBy = u.id; obj.wf = Object.assign({}, obj.wf || {}, { acc: 'pending', hist: [{ t: 'assign', by: u.id, to: obj.owner, at: Date.now() }] }); ev = ['إسناد مهمة', obj.title, 'إلى ' + ((byId(C, obj.owner) || {}).name || '')]; } else obj.assignedBy = ''; }
  else { const apv = canAp(old); if (old.owner !== u.id && !apv) { need(u, 'team'); if (!seeScope(u, byId(C, old.owner))) throw new UErr('غير مسموح'); }
    const req0 = wfReq(old), tgt = obj.owner && obj.owner !== old.owner ? byId(C, obj.owner) : null;
    const okDirect = tgt && can(u, 'assign') && inScope(u, tgt), okReq = tgt && apv && req0 && ((req0.type === 'transfer' && req0.to === obj.owner) || (req0.type === 'decline' && obj.owner === old.assignedBy));
    obj.owner = (okDirect || okReq) ? obj.owner : old.owner; obj.assignedBy = old.assignedBy || ''; obj.wf = obj.wf || old.wf || null;
    if (old.wf && old.wf.strict && !apv && u.id === old.owner) { obj.wf.strict = true; if (obj.done && !old.done) { obj.done = false; obj.doneAt = null; obj.wf.req = { type: 'done', by: u.id, at: Date.now(), note: (obj.wf.req && obj.wf.req.note) || '' }; } if (String(obj.due || '') !== String(old.due || '')) obj.due = old.due; }
    if (obj.wf && old.wf && old.wf.strict && !apv) obj.wf.strict = true;
    const req1 = wfReq(obj);
    if (req1 && (!req0 || req1.at !== req0.at)) { if (u.id !== old.owner && !apv) obj.wf.req = req0; else { req1.by = u.id; req1.at = req1.at || Date.now(); req1.ap = approverFor(old); ev = ['طلب: ' + ({ transfer: 'تحويل مهمة', due: 'تغيير موعد', done: 'اعتماد إنجاز', decline: 'اعتذار عن مهمة' }[req1.type] || req1.type), old.title, (req1.to ? 'إلى ' + ((byId(C, req1.to) || {}).name || '') + ' · ' : '') + (req1.due ? 'الموعد المقترح ' + req1.due + ' · ' : '') + (req1.note || '')]; } }
    if (req0 && !req1 && u.id !== old.owner && !apv) obj.wf.req = req0;
    if (req0 && !wfReq(obj) && apv && u.id !== old.owner) ev = [(obj.wf && obj.wf.last === 'rej' ? 'رفض ' : 'اعتماد ') + ({ transfer: 'تحويل', due: 'تغيير موعد', done: 'إنجاز', decline: 'اعتذار' }[req0.type] || ''), old.title, ''];
    if (obj.owner !== ow0) { obj.wf = obj.wf || {}; obj.wf.hist = (obj.wf.hist || []).concat([{ t: 'transfer', by: u.id, from: ow0, to: obj.owner, at: Date.now() }]); obj.wf.acc = 'pending'; ev = ['تحويل مهمة', obj.title, 'من ' + ((byId(C, ow0) || {}).name || '') + ' إلى ' + ((byId(C, obj.owner) || {}).name || '')]; } }
  obj.calId = old ? (old.calId || '') : ''; if (obj.todo === 'new' && old && old.todo && old.todo !== 'new') obj.todo = old.todo;
  ['done', 'star', 'pv'].forEach(k => obj[k] = !!obj[k]); if (!obj.due) obj.due = null;
  // v116: تعديل تم بدون إنترنت وتعارض مع تعديل أحدث من مستخدم آخر — تُحفظ النسخة الأخرى في سلة المحذوفات ولا تضيع
  const offAt = Number(obj._off || 0); delete obj._off; let conf = null;
  if (mg287 && mg287.conf.length) { if (old._by && old._by !== u.id) conf = (byId(C, old._by) || {}).name || 'مستخدم آخر'; await keep287(db, C, 'item', old, 'نسخة قبل التعارض'); }
  else if (!mg287 && old && offAt && Number(old._at || 0) > offAt && old._by && old._by !== u.id) { conf = (byId(C, old._by) || {}).name || 'مستخدم آخر';
    await db.prepare('INSERT INTO trash (id, tn, kind, rid, title, data, uid, uname, priv, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), tn, 'item', String(old.id), ('نسخة قبل التعارض — ' + (old.title || '')).slice(0, 200), J(old), u.id, u.name || '', old.space === 'p' ? 1 : 0, Date.now()).run(); }
  obj._at = Date.now(); obj._by = u.id;
  await upItem(db, tn, obj, Date.now()).run(); await enqueue(db, C, 'item', obj.id, 'saveItem', [obj]); if (ev) await audit(db, C, ev[0], ev[1], ev[2]);
  return { calId: obj.calId || '', todo: obj.todo || '', conflict: conf, merged: !!(mg287 && mg287.diff) }; }
async function goneMark(db, tn, kind, id) { await db.prepare('INSERT INTO gone (tn, kind, id, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at').bind(tn, kind, String(id), Date.now()).run(); }
async function nDeleteItem(env, C, id) { const db = env.DB, u = C.u, tn = C.tn; const row = await db.prepare('SELECT data FROM items WHERE tn = ? AND id = ?').bind(tn, String(id)).first(); if (!row) return true; const o = JSON.parse(row.data);
  if (o.space === 'p' && o.owner !== u.id) throw new UErr('غير مسموح'); if (o.space === 'p' && !C.po) throw new UErr('أعمالك الخاصة مقفلة — افتحها بالرقم السري أولاً');
  if (!xcan(C.X, u, 'del')) throw new UErr('ليس لديك صلاحية الحذف');
  if (o.owner !== u.id && o.assignedBy !== u.id) { need(u, 'team'); if (!seeScope(u, byId(C, o.owner))) throw new UErr('غير مسموح'); }
  else if (o.owner === u.id && !can(u, 'team') && o.assignedBy && o.assignedBy !== u.id) throw new UErr('لا يمكنك حذف مهمة أسندها لك المدير');
  const ab = o.assignedBy ? byId(C, o.assignedBy) : null; if (ab && ab.id !== u.id && u.role !== 'owner' && rank(ab.role) > rank(u.role)) throw new UErr('لا يمكنك حذف مهمة أسندها ' + ab.name);
  if (o.owner !== u.id || o.assignedBy) await audit(db, C, 'حذف مهمة', o.title, 'صاحبها: ' + ((byId(C, o.owner) || {}).name || ''));
  await db.prepare('DELETE FROM items WHERE tn = ? AND id = ?').bind(tn, String(id)).run(); await goneMark(db, tn, 'item', id); await enqueue(db, C, 'item', id, 'deleteItem', [id]); return true; }
function projGuard(C, meta) { if (meta.space === 'p') { if (meta.createdBy !== C.u.id) throw new UErr('غير مسموح'); if (!C.po) throw new UErr('أعمالك الخاصة مقفلة — افتحها بالرقم السري أولاً'); } else need(C.u, 'projectsEdit'); }
function contactGuard(C, c) { if (c.space === 'p') { if (c.createdBy !== C.u.id) throw new UErr('غير مسموح'); if (!C.po) throw new UErr('أعمالك الخاصة مقفلة — افتحها بالرقم السري أولاً'); return; }
  need(C.u, 'projects'); if (!xcan(C.X, C.u, 'clients') && !(c.cat === 'contractor' && xcan(C.X, C.u, 'brk'))) throw new UErr('ليس لديك صلاحية تعديل بيانات العملاء'); }
function validateClaimPayments(p, old) {
  (p.claims || []).forEach((r, index) => {
    if (!Array.isArray(r.paymentLog)) return;
    const ids = new Set(); let sum = 0;
    r.paymentLog.forEach(entry => {
      if (!entry || !entry.id || ids.has(entry.id)) throw new UErr('سجل التحصيل يحتوي على دفعات مكررة أو غير معرّفة');
      ids.add(entry.id);
      const value = Number(entry.value);
      if (!Number.isFinite(value) || value <= 0) throw new UErr('مبلغ التحصيل غير صحيح');
      if (!entry.legacy) {
        const date = String(entry.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date)) || new Date(date + 'T12:00:00Z').toISOString().slice(0, 10) !== date || date > today()) throw new UErr('تاريخ التحصيل غير صحيح');
      }
      if (!entry.voided) sum += value;
    });
    const paid = Number(r.paid || 0);
    if (!Number.isFinite(paid) || Math.abs(Math.round(sum * 100) / 100 - paid) > .005) throw new UErr('إجمالي التحصيل لا يطابق سجل الدفعات');
    const previous = old && (r.id ? (old.claims || []).find(x => x.id === r.id) : (old.claims || [])[index]);
    if (paid > Number(r.amount || 0) + .005 && !(previous && Number(previous.paid) === paid && Number(previous.amount) === Number(r.amount))) throw new UErr('التحصيل يتجاوز قيمة المطالبة');
  });
}
function validateProjectWorkflow(p, old) {
  const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d)) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
  const changedDates = !old || p.start !== old.start || p.end !== old.end;
  if (changedDates && ((p.start && !valid(p.start)) || (p.end && !valid(p.end)) || (p.start && p.end && p.end < p.start))) throw new UErr('راجع تاريخ بداية المشروع وتسليمه');
  if ((!old || p.clientWaitingDue !== old.clientWaitingDue) && p.clientWaitingDue && !valid(p.clientWaitingDue)) throw new UErr('راجع موعد رد العميل');
  const brief = p.executionBrief;
  if (!brief || (old && JSON.stringify(brief) === JSON.stringify(old.executionBrief))) return;
  if (brief.reviewedAt) {
    if (!valid(brief.reviewedAt) || !String(p.pmUser || p.deliveryOwner || '').trim() || !String(p.client || '').trim() || !String(brief.scope || '').trim() || !valid(p.start) || !valid(p.end) || p.end < p.start) throw new UErr('بيانات تسليم المشروع غير مكتملة');
    if (p.clientWaitingDue && !valid(p.clientWaitingDue)) throw new UErr('راجع موعد رد العميل');
    if (!String(brief.approval || '').trim()) throw new UErr('سجل مرجع اعتماد نطاق العمل');
  }
  if (brief.source === 'issuedQuote') {
    const revision = Number.isInteger(p.acceptedQuoteRevision) ? p.acceptedQuoteRevision : -1;
    const accepted = (p.qRevs || [])[revision], quote = accepted && accepted.issuedQuote;
    if (!quote || brief.revision !== revision || brief.scope !== (quote.scope || '') || brief.exclusions !== (quote.exclusions || '') || brief.duration !== (quote.duration || '') || brief.approval !== (accepted.approvalRef || '')) throw new UErr('نطاق التنفيذ لا يطابق نسخة العرض المعتمدة');
  } else if (brief.source !== 'contract') throw new UErr('مصدر نطاق التنفيذ غير صحيح');
  else if (Number.isInteger(p.acceptedQuoteRevision) && (p.qRevs || [])[p.acceptedQuoteRevision]?.issuedQuote) throw new UErr('استخدم نطاق نسخة العرض المعتمدة في تسليم التنفيذ');
}
function validateProjectTransition152(p, old) {
  const valid=d=>/^\d{4}-\d{2}-\d{2}$/.test(String(d||''))&&!isNaN(Date.parse(d))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;
  const now=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if(old&&old.status==='study'&&p.status!==old.status&&!['quote','lost'].includes(p.status))throw new UErr('انتقل من الدراسة إلى إعداد عرض السعر أولًا');
  if(p.handoffDraft&&JSON.stringify(p.handoffDraft)!==JSON.stringify(old?.handoffDraft)){const F=p.handoffDraft.fields||{};if((F.start&&!valid(F.start))||(F.end&&!valid(F.end))||(F.start&&F.end&&F.end<F.start))throw new UErr('راجع تواريخ مسودة التسليم');}
  const L=p.pauses||[],before=old?.pauses||[],changed=JSON.stringify(L)!==JSON.stringify(before),statusChanged=old&&old.status!==p.status;
  if(!changed&&!(statusChanged&&(p.status==='hold'||old.status==='hold')))return;
  if(!Array.isArray(L)||L.length>500)throw new UErr('سجل فترات التوقف غير صحيح');
  const ids=new Set;let end='';for(const x of [...L].sort((a,b)=>String(a.start).localeCompare(String(b.start)))){if(!x.id||ids.has(x.id)||!valid(x.start)||x.start>now||!String(x.reason||'').trim()||x.exclude!==true||(x.end&&(!valid(x.end)||x.end<x.start||x.end>now))||(end&&x.start<end))throw new UErr('راجع سبب وفترات التوقف؛ يجب ألا تتداخل');ids.add(x.id);end=x.end||'9999-12-31';}
  for(const x of before){const n=L.find(y=>y.id===x.id);if(!n||n.start!==x.start||n.reason!==x.reason||n.exclude!==x.exclude||n.resumeStatus!==x.resumeStatus||(x.end&&JSON.stringify(n)!==JSON.stringify(x)))throw new UErr('فترات التوقف السابقة سجل معتمد ولا تحذف أو تعدل');}
  const open=L.filter(x=>!x.end);if(open.length>1||open.length&&p.status!=='hold')throw new UErr('استئناف المشروع يتطلب إغلاق فترة التوقف');
  if(statusChanged&&p.status==='hold'){const x=open[0];if(!x||before.some(y=>y.id===x.id)||x.resumeStatus!==old.status||!['active','contract'].includes(old.status))throw new UErr('سجل فترة التوقف وسببه قبل إيقاف المشروع');}
  if(statusChanged&&old.status==='hold'){const x=before.find(x=>!x.end),n=x&&L.find(y=>y.id===x.id);if(x&&(!n?.end||!String(n.resumeNote||'').trim()||p.status!==x.resumeStatus))throw new UErr('سجل نتيجة المراجعة وأغلق التوقف عند الاستئناف');if(!x&&!(p.log||[]).some(x=>x.kind==='استئناف مشروع'&&x.date===now&&String(x.details||'').trim()))throw new UErr('وثق استئناف المشروع ذي التوقف السابق غير المؤرخ');}
}

function validateProjectTransition149(p, old) {
  if (!old || p.status === old.status) return;
  if (old.status === 'quote' && ['contract', 'active', 'hold', 'done'].includes(p.status)) {
    if (p.status !== 'contract') throw new UErr('اعتمد العرض وانتقل إلى مرحلة التعاقد أولًا');
    const n = p.acceptedQuoteRevision, r = Number.isInteger(n) && (p.qRevs || [])[n], q = r && r.issuedQuote;
    const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d)) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
    const now = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    if (!q || n !== p.qRevs.length - 1 || !String(r.approvedBy || '').trim() || !String(r.approvalRef || '').trim() || !valid(r.approvedDate) || !valid(q.date) || r.approvedDate < q.date || r.approvedDate > now || !String(q.scope || '').trim() || !(Number(q.amount) > 0)) throw new UErr('أكمل اعتماد أحدث نسخة محفوظة من العرض قبل التعاقد');
    const expiry = new Date(q.date + 'T12:00:00Z'); expiry.setUTCDate(expiry.getUTCDate() + Number(q.validDays || 0));
    if (!(Number(q.validDays) > 0) || r.approvedDate > expiry.toISOString().slice(0,10)) throw new UErr('موافقة العرض خارج مدة الصلاحية');
    if (Math.abs(Number(p.agreed || 0) - Number(q.amount)) > .005 || p.taxMode !== q.taxMode || Number(p.vat) !== Number(q.vat)) throw new UErr('قيمة التعاقد لا تطابق نسخة العرض المعتمدة');
  }
  if (old.status === 'contract' && p.status === 'active') {
    const b=p.executionBrief || {};
    if (!b.reviewedAt || !String(p.pmUser || p.deliveryOwner || '').trim() || !p.start || !p.end || !String(b.scope || '').trim() || !String(p.contractRef || (b.source === 'contract' ? b.approval : '') || '').trim()) throw new UErr('راجع النطاق والمسؤول والتواريخ ومرجع العقد أو أمر التعميد قبل التنفيذ');
  }
}
async function nRecordMeetingOutcome152(env,C,id){
 const db=env.DB,u=C.u,tn=C.tn,row=await db.prepare('SELECT data FROM items WHERE tn = ? AND id = ?').bind(tn,String(id)).first();if(!row)throw new UErr('الاجتماع غير موجود');const x=JSON.parse(row.data);if(x.kind!=='meeting')throw new UErr('السجل ليس اجتماعًا');if(x.owner!==u.id&&x.assignedBy!==u.id){need(u,'team');if(!seeScope(u,byId(C,x.owner)))throw new UErr('الاجتماع خارج نطاقك')}if(x.space==='p'&&(x.owner!==u.id||!C.po))throw new UErr('افتح مساحة الأعمال الخاصة أولًا');
 const r=x.meetingResult;if(r?.schema===2){const valid=d=>/^\d{4}-\d{2}-\d{2}$/.test(String(d||''))&&!isNaN(Date.parse(d))&&new Date(d+'T12:00:00Z').toISOString().slice(0,10)===d;if(!['general','quote_change'].includes(r.outcomeType)||r.actionDue&&!valid(r.actionDue)||r.action&&(!String(r.actionOwner||'').trim()||!r.actionDue)||String(r.actionOwner||'').length>250)throw new UErr('راجع مسؤول الخطوة التالية وموعدها ونوع النتيجة');}if(!r||!String(r.text||'').trim()||String(r.text).length>5000||String(r.action||'').length>1500)throw new UErr('راجع نتيجة الاجتماع والخطوة التالية');
 const finish=async(logged,projectId,event,updatedAt)=>{x.meetingResult={...r,projectLogged:logged};await upItem(db,tn,x,Date.now()).run();await enqueue(db,C,'item',x.id,'saveItem',[x]);return{logged,projectId,event,updatedAt}};
 if(x.linkMode==='none'||!x.project&&!x.projectId)return finish(true,'',null,0);
 if(x.pv&&x.space!=='p')return finish('private-task','',null,0);
 need(u,'projects');let pId=x.projectId;if(!pId){const rows=await db.prepare('SELECT data FROM projects WHERE tn = ? AND name = ? AND space = ?').bind(tn,x.project||'',x.space||'').all();const list=(rows.results||[]).map(z=>JSON.parse(z.data)).filter(p=>!x.client||p.client===x.client);if(list.length!==1)throw new UErr('اختر ارتباط المشروع صراحةً قبل تسجيل النتيجة في سجله');pId=list[0].id}
 for(let attempt=0;attempt<3;attempt++){const pr=await db.prepare('SELECT data, updated_at FROM projects WHERE tn = ? AND id = ?').bind(tn,String(pId)).first();if(!pr)throw new UErr('المشروع المرتبط غير موجود');const p=JSON.parse(pr.data);if((p.space||'')!==(x.space||'')||x.project&&p.name!==x.project||x.client&&p.client!==x.client||p.space==='p'&&(p.createdBy!==u.id||!C.po))throw new UErr('راجع ارتباط الاجتماع بالمشروع وصلاحيته');const existing=(p.log||[]).find(e=>e.meetingId===x.id&&e.kind==='نتيجة اجتماع'&&(e.outcomeId===r.id||e.id===r.id));if(existing)return finish(true,p.id,existing,p.updatedAt||0);
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),event={id:r.id||crypto.randomUUID(),meetingId:x.id,outcomeId:r.id,agreement:r.text,responsible:r.actionOwner||'',nextAction:r.action||'',nextDate:r.actionDue||'',date,at:Date.now(),by:u.id,kind:'نتيجة اجتماع',subject:x.title,details:'الاجتماع: '+x.due+' — '+String(r.text).trim()+(r.actionOwner?' — المسؤول: '+r.actionOwner:'')+(r.action?' — الخطوة التالية: '+r.action:'')+(r.actionDue?' — موعد الخطوة: '+r.actionDue:'')};if(r.outcomeType==='quote_change'){p.quoteChangeRequests=p.quoteChangeRequests||[];if(!p.quoteChangeRequests.some(q=>q.id===r.id))p.quoteChangeRequests.push({id:r.id,meetingId:x.id,date,text:r.text,action:r.action||'',owner:r.actionOwner||'',due:r.actionDue||'',state:'review'});}p.log=[...(p.log||[]),event];p.followEvents=[...(p.followEvents||[]),{...event,kind:'meeting',text:event.subject+' — '+event.details}];const now=Date.now();p.updatedAt=now;p.updatedBy=u.id;if(J(p).length>90000)throw new UErr('سجل المشروع ممتلئ؛ راجع مدير النظام لإكمال توثيق النتيجة');const update=await db.prepare('UPDATE projects SET data = ?, updated_at = ? WHERE tn = ? AND id = ? AND updated_at = ?').bind(J(p),now,tn,String(p.id),pr.updated_at).run();if(!update.meta?.changes)continue;await enqueue(db,C,'project',p.id,'saveProject',[p,0,true]);await audit(db,C,'توثيق نتيجة اجتماع',x.title,p.name);return finish(true,p.id,event,now)}throw new UErr('المشروع يُحدَّث الآن؛ أعد حفظ النتيجة دون تكرار التسجيل')
}

// v157: enforce project-step permission on every change, not only handoff.
function guardProjectPermissions157(C,p,old){
 if(p.space==='p')return;
 if(old&&J(p.steps||[])!==J(old.steps||[]))need(C.u,'stepsEdit');
 if(!old&&!can(C.u,'finance')){FINK.forEach(k=>delete p[k]);if(Array.isArray(p.visits))p.visits.forEach(v=>{delete v.fee;delete v.paid;delete v.paidDate});if(Array.isArray(p.phases))p.phases.forEach(v=>delete v.amount)}
}

// v275: عند تعديل مستخدمَين للمشروع نفسه، السجلات التي تُضاف فقط (السجل، أحداث المتابعة) تُدمج ولا يمسح أحدهما ما أضافه الآخر
const APPEND275 = new Set(['log', 'followEvents']);
function mergeLog275(a, b) { const key = x => x && (x.id || [x.date, x.at, x.kind, x.subject, x.details].join('|')); const seen = new Set(b.map(key)); return a.filter(x => !seen.has(key(x))).concat(b).sort((x, y) => String(x && x.date || '').localeCompare(String(y && y.date || ''))); }
async function nSaveProject(env, C, p, base, force) { const db = env.DB, tn = C.tn, s287 = take287(p); if (!p || !p.id || !String(p.name || '').trim()) throw new UErr('اكتب اسم المشروع'); if (J(p).length > 600000) throw new UErr('بيانات المشروع كبيرة جداً — احذف بعض الملفات أو الجداول');
  const row = await db.prepare('SELECT data, updated_at FROM projects WHERE tn = ? AND id = ?').bind(tn, String(p.id)).first(), old = row ? JSON.parse(row.data) : null;
  let merged = false; const chg = Array.isArray(p._chg) ? p._chg.filter(k => typeof k === 'string' && !/^(id|createdBy|space|updatedAt|updatedBy)$/.test(k)) : null; delete p._chg;
  if (old && !force && s287) { // v287: الدمج الآمن
    const priv = old.space === 'p' ? old.createdBy === C.u.id : true; if (!priv) throw new UErr('غير مسموح');
    const seen = old.space === 'p' || can(C.u, 'finance') ? old : stripFin(old), r = merge287(old, p, s287, seen); merged = differs287(seen === old ? r.m : stripFin(r.m), p);
    if (!differs287(r.m, old)) return merged ? { updatedAt: old.updatedAt || 0, merged: true, p: seen } : { updatedAt: old.updatedAt || 0 };
    if (r.conf.length) await keep287(db, C, 'project', old, 'نسخة قبل التعارض', seen === old ? undefined : ''); // بيانات مالية: تظهر للإدارة فقط
    p = r.m; }
  else if (old && !force && !base && !(chg && chg.length)) { // جهاز بنسخة قديمة من البرنامج لا يذكر ما غيّره: لا تُستبدل النسخة الحالية
    if (!differs287(p, old)) return { updatedAt: old.updatedAt || 0 };
    await keep287(db, C, 'project', p, 'نسخة لم تُعتمد من جهاز قديم'); throw new UErr('هذا الجهاز يعمل بنسخة قديمة من البرنامج — أعد تحميل الصفحة ثم كرّر التعديل. نسختك محفوظة في «سلة المحذوفات»'); }
  else if (old && !force && (!base || Number(old.updatedAt || 0) > Number(base) + 1000)) {
    // v122: دمج تلقائي حقلاً حقلاً — تعديلك يُطبَّق على أحدث نسخة دون إلغاء تعديلات الآخرين
    if (chg && chg.length) { const m = JSON.parse(J(old)); chg.forEach(k => { if (k in p) m[k] = (APPEND275.has(k) && Array.isArray(p[k]) && Array.isArray(old[k])) ? mergeLog275(old[k], p[k]) : p[k]; else delete m[k]; }); p = m; merged = true; }
    else throw new UErr('CONFLICT:' + ((byId(C, old.updatedBy) || {}).name || '') + '|' + old.updatedAt); }
  if (old && old.cReq && (!p.cReq || Number(p.cReq.at || 0) < Number(old.cReq.at || 0))) { p.cReq = old.cReq; if (p.share && p.share.data && old.share && old.share.data && old.share.data.rq) p.share.data.rq = old.share.data.rq; } // v274: لا يُفقد طلب العميل عند حفظ نسخة أقدم
  if (old) { projGuard(C, { space: old.space || '', createdBy: old.createdBy || '' }); p.createdBy = old.createdBy || C.u.id; p.space = old.space || ''; if (p.space !== 'p' && !can(C.u, 'finance')) keepFin(p, old); }
  else { p.createdBy = C.u.id; p.space = p.space === 'p' ? 'p' : ''; projGuard(C, p); } delete p._nofin;
  guardProjectPermissions157(C,p,old);
  validateClaimPayments(p, old);
  validateProjectTransition152(p, old);
  validateProjectTransition149(p, old);
  validateProjectWorkflow(p, old);
  if (old && p.executionBrief?.reviewedAt && J(p.executionBrief) !== J(old.executionBrief)) {
    const previousSteps = new Set((old.steps || []).map(s => String(s.name || '').trim()));
    if ((p.steps || []).some(s => String(s.name || '').trim() && !previousSteps.has(String(s.name).trim()))) need(C.u, 'stepsEdit');
  }
  await archive278(db, tn, p); if (J(p).length > PMAX278) throw new UErr('بيانات المشروع كبيرة جداً — احذف بعض الملفات أو الجداول');
  const now = Date.now(); p.updatedAt = now; p.updatedBy = C.u.id; await upProj(db, tn, p, now).run(); await enqueue(db, C, 'project', p.id, 'saveProject', [p, 0, true]); return merged ? { updatedAt: now, merged: true, p: p.space==='p'||can(C.u,'finance')?p:stripFin(p) } : { updatedAt: now }; }
function validateBrokerValues(contact, old) {
  (contact.refs || []).forEach((entry, i) => {
    const previous = entry.id ? (old?.refs || []).find(r => r.id === entry.id) : old?.refs?.[i];
    if (previous && ['val', 'pct', 'coll'].every(k => Number(entry[k] || 0) === Number(previous[k] || 0))) return;
    const value = Number(entry.val || 0), percentage = Number(entry.pct || 0), collected = Number(entry.coll || 0);
    if (![value, percentage, collected].every(Number.isFinite) || value < 0 || percentage < 0 || percentage > 100 || collected < 0 || collected > value * percentage / 100 + .005) throw new UErr('راجع قيمة العقد ونسبة العمولة والمحصّل');
  });
}
async function nSaveContact(env, C, c) { const db = env.DB, tn = C.tn, s287 = take287(c); let mg287 = false; if (!c || !c.id || !String(c.name || '').trim()) throw new UErr('اكتب اسم العميل'); if (J(c).length > 90000) throw new UErr('بيانات العميل كبيرة جداً');
  const row = await db.prepare('SELECT data FROM contacts WHERE tn = ? AND id = ?').bind(tn, String(c.id)).first(), old = row ? JSON.parse(row.data) : null;
  if (old && s287) { if (old.space === 'p' && old.createdBy !== C.u.id) throw new UErr('غير مسموح'); const hid = old.space !== 'p' && !xcan(C.X, C.u, 'brk'), r = merge287(old, c, s287, hid ? Object.assign({}, old, { refs: [] }) : old);
    mg287 = differs287(hid ? Object.assign({}, r.m, { refs: [] }) : r.m, c); if (!differs287(r.m, old)) return mg287 ? { merged: true } : true; if (r.conf.length) await keep287(db, C, 'contact', old, 'نسخة قبل التعارض', hid ? '' : undefined); c = r.m; if (hid) c.refs = old.refs || []; } // v287
  if (old) { contactGuard(C, { space: old.space || '', createdBy: old.createdBy || '', cat: old.cat || c.cat || '' }); c.createdBy = old.createdBy || C.u.id; c.space = old.space || ''; if (old.cat === 'contractor' && !xcan(C.X, C.u, 'brk') && c.space !== 'p') c.refs = old.refs || []; }
  else { c.createdBy = C.u.id; c.space = c.space === 'p' ? 'p' : ''; contactGuard(C, c); }
  validateBrokerValues(c, old);
  c.updatedAt = Date.now(); await upCont(db, tn, c, c.updatedAt).run(); await enqueue(db, C, 'contact', c.id, 'saveContact', [c]); return mg287 ? { merged: true } : true; }
async function nDelete(env, C, kind, id) { const db = env.DB, tn = C.tn, table = DEL[kind]; const row = await db.prepare(`SELECT data FROM ${table} WHERE tn = ? AND id = ?`).bind(tn, String(id)).first(); if (!row) return true; const o = JSON.parse(row.data);
  if (kind === 'contact') contactGuard(C, o); else projGuard(C, { space: o.space || '', createdBy: o.createdBy || '' }); if (!xcan(C.X, C.u, 'del')) throw new UErr('ليس لديك صلاحية الحذف');
  await db.prepare(`DELETE FROM ${table} WHERE tn = ? AND id = ?`).bind(tn, String(id)).run(); await goneMark(db, tn, kind, id); if (kind === 'project' && o.space !== 'p') await audit(db, C, 'حذف مشروع', o.name, '');
  await enqueue(db, C, kind, id, { project: 'deleteProject', contact: 'deleteContact' }[kind], [id]); return true; }
async function nUsersOp(env, C, fn, a) { // عمليات المستخدمين: تُطبَّق في Google مباشرة (حتى تبقى الإشعارات والبريد متوافقة) ثم تُحدَّث هنا فوراً
  const db = env.DB, u = C.u; if (fn === 'listUsers') { need(u, 'users'); return usersFor(u, C.US); }
  if (!(fn === 'updateUser' && a[0] === u.id)) need(u, 'users');
  if (fn === 'updateUser') { const tgt = byId(C, a[0]); if (!tgt) throw new UErr('المستخدم غير موجود'); if (a[0] !== u.id && !canManage(u, tgt)) throw new UErr(tgt.role === 'owner' ? 'لا يمكن تعديل حساب المالك إلا من قِبله' : 'غير مسموح بتعديل مستخدم في مستواك نفسه أو أعلى أو خارج فرعك/قسمك'); }
  if (fn === 'deleteUser') { const tgt = byId(C, a[0]); if (!tgt || !canManage(u, tgt)) throw new UErr('غير مسموح'); }
  const gt = await gtFor(db, C.tn, u.id); if (!gt) throw new UErr('سجّل الخروج ثم الدخول مرة واحدة لتفعيل إدارة المستخدمين على الخادم الجديد');
  await drain(env, 15000); const r = await gasCall(env, gt, fn, a); if (!r.ok) throw new UErr(r.error || 'تعذّر التنفيذ'); const now = Date.now(), B = [];
  (Array.isArray(r.data) ? r.data : []).filter(x => x && x.id && x.username !== undefined).forEach(x => B.push(upUser(db, C.tn, x, now)));
  if (fn === 'deleteUser') { B.push(db.prepare('DELETE FROM users WHERE tn = ? AND id = ?').bind(C.tn, a[0]), db.prepare('DELETE FROM sess2 WHERE tn = ? AND uid = ?').bind(C.tn, a[0]), db.prepare('DELETE FROM auth WHERE tn = ? AND uid = ?').bind(C.tn, a[0]));
    const L = await rowsOf(db, 'items', C.tn); L.forEach(o => { if (o.owner === a[0]) { if (o.space === 'p') B.push(db.prepare('DELETE FROM items WHERE tn = ? AND id = ?').bind(C.tn, o.id)); else { o.owner = u.id; if (o.assignedBy === u.id) o.assignedBy = ''; B.push(upItem(db, C.tn, o, now)); } } else if (o.assignedBy === a[0]) { o.assignedBy = ''; B.push(upItem(db, C.tn, o, now)); } }); }
  if (fn === 'addUser' && a[3]) { const nu = (Array.isArray(r.data) ? r.data : []).find(x => x.username === String(a[0] || '').trim().toLowerCase()); if (nu) await setAuth(db, C.tn, nu.id, a[3]); }
  if (fn === 'updateUser' && a[1] && a[1].password) { await setAuth(db, C.tn, a[0], a[1].password); B.push(db.prepare('DELETE FROM sess2 WHERE tn = ? AND uid = ? AND th != ?').bind(C.tn, a[0], C.th)); }
  if (fn === 'updateUser' && a[1] && a[1].active === false) B.push(db.prepare('DELETE FROM sess2 WHERE tn = ? AND uid = ?').bind(C.tn, a[0]));
  await batchAll(db, B); await audit(db, C, { addUser: 'إضافة مستخدم', updateUser: 'تعديل مستخدم', deleteUser: 'حذف مستخدم' }[fn], (byId(C, a[0]) || {}).name || a[1] || '', ''); await bump(db, C.tn); return r.data; }
async function nPriv(env, C, fn, a) { const db = env.DB, u = C.u, tn = C.tn;
  if (fn === 'lockPriv') { await db.prepare('UPDATE sess2 SET pv = 0 WHERE th = ?').bind(C.th).run(); return true; }
  const privData = async () => { const items = (await rowsOf(db, 'items', tn)).filter(x => x.space === 'p' && x.owner === u.id), projects = (await rowsOf(db, 'projects', tn)).filter(p => p.space === 'p' && p.createdBy === u.id), contacts = (await rowsOf(db, 'contacts', tn)).filter(c => c.space === 'p' && c.createdBy === u.id); return { priv: { pin: !!(await db.prepare('SELECT 1 x FROM pins WHERE tn = ? AND uid = ?').bind(tn, u.id).first()), open: true }, items, projects, contacts }; };
  const open = () => db.prepare('UPDATE sess2 SET pv = ? WHERE th = ?').bind(Date.now() + PRIV_MIN * 60000, C.th).run();
  if (fn === 'unlockPriv') { const p = await db.prepare('SELECT salt, hash FROM pins WHERE tn = ? AND uid = ?').bind(tn, u.id).first(), k = 'pf:' + tn + ':' + u.id, n = await throttle(db, k);
    if (p) { if ((await pbk(p.salt, String(a[0] ?? '').trim())) !== p.hash) { await failTry(db, k, n); throw new UErr('الرقم السري غير صحيح'); } await open(); return privData(); }
    const gt = await gtFor(db, tn, u.id); if (!gt) throw new UErr('سجّل الخروج ثم الدخول مرة واحدة لفتح أعمالك الخاصة على الخادم الجديد');
    const r = await gasCall(env, gt, 'unlockPriv', a); if (!r.ok) throw new UErr(r.error || 'الرقم السري غير صحيح');
    if (r.data && r.data.priv && r.data.priv.pin) { const salt = rnd(16); await db.prepare('INSERT INTO pins (tn, uid, salt, hash) VALUES (?, ?, ?, ?) ON CONFLICT(tn, uid) DO UPDATE SET salt = excluded.salt, hash = excluded.hash').bind(tn, u.id, salt, await pbk(salt, String(a[0] ?? '').trim())).run(); }
    await importFrom(db, tn, r.data || {}, u.id, true); await open(); return privData(); }
  if (fn === 'setPrivPin') { const a2 = await db.prepare('SELECT salt, hash FROM auth WHERE tn = ? AND uid = ?').bind(tn, u.id).first(); if (!a2 || (await pbk(a2.salt, a[0])) !== a2.hash) throw new UErr('كلمة مرور الحساب غير صحيحة');
    const pin = String(a[1] ?? '').trim(); if (!pin) await db.prepare('DELETE FROM pins WHERE tn = ? AND uid = ?').bind(tn, u.id).run();
    else { if (pin.length < 4 || pin.length > 20) throw new UErr('الرقم السري من 4 إلى 20 حرفاً أو رقماً'); const salt = rnd(16); await db.prepare('INSERT INTO pins (tn, uid, salt, hash) VALUES (?, ?, ?, ?) ON CONFLICT(tn, uid) DO UPDATE SET salt = excluded.salt, hash = excluded.hash').bind(tn, u.id, salt, await pbk(salt, pin)).run(); await open(); }
    return privData(); } }
async function nAudit(env, C, n) { const db = env.DB; need(C.u, 'audit'); const R = (await db.prepare('SELECT at, by, byName, action, target, details FROM audit WHERE tn = ? ORDER BY at DESC LIMIT ?').bind(C.tn, Math.min(Number(n) || 400, 2000)).all()).results
  .map(r => ({ at: new Date(r.at + 3 * 3600000).toISOString().slice(0, 16).replace('T', ' '), by: r.by, byName: r.byName, action: r.action, target: r.target, details: r.details }));
  let old = []; const gt = await gtFor(db, C.tn, C.u.id); if (gt) { try { const g = await gasCall(env, gt, 'listAudit', [n]); if (g.ok) old = g.data || []; } catch (e) {} }
  const seen = new Set(R.map(r => r.at + r.action + r.target)); const all = R.concat(old.filter(r => !seen.has(r.at + r.action + r.target)));
  return (C.u.role === 'owner' || C.u.role === 'ceo') ? all : all.filter(r => r.by === C.u.id || seeScope(C.u, byId(C, r.by))); }

// ---------- سلة المحذوفات والإنجازات والصلاحيات الإضافية والإجازات ----------
const TRASH = new Set(['trashPut', 'trashList', 'trashDel', 'achList', 'achPut', 'achDel', 'xpGet', 'xpSet', 'holSet', 'orgSet', 'diagLog']);
async function trashOp(db, C, fn, a) { const u = C.u, tn = C.tn, big = ['owner', 'ceo', 'branch'].includes(u.role), now = Date.now();
  if (fn === 'trashPut') { const [kind, o] = a; if (!o || !o.id || !['item', 'project', 'contact', 'ref'].includes(kind)) throw new UErr('بيانات غير صالحة'); const d = J(o); if (d.length > 120000) throw new UErr('العنصر كبير جداً');
    await db.batch([db.prepare('INSERT INTO trash (id, tn, kind, rid, title, data, uid, uname, priv, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), tn, kind, String(o.id), String(o.title || o.name || o.co || '').slice(0, 200), d, u.id, u.name || '', o.space === 'p' || o.pv ? 1 : 0, now), db.prepare('DELETE FROM trash WHERE tn = ? AND at < ?').bind(tn, now - 30 * 864e5)]); return true; }
  if (fn === 'trashList') { if (!xcan(C.X, u, 'trash')) throw new UErr('ليس لديك صلاحية سلة المحذوفات'); const r = (await db.prepare('SELECT id, kind, rid, title, data, uid, uname, priv, at FROM trash WHERE tn = ? AND at > ? ORDER BY at DESC LIMIT 400').bind(tn, now - 30 * 864e5).all()).results;
    return r.filter(x => x.uid === u.id || (big && !x.priv)).map(x => Object.assign(x, { data: JSON.parse(x.data || 'null') })); }
  if (fn === 'trashDel') { const x = await db.prepare('SELECT uid, priv, kind, rid FROM trash WHERE id = ? AND tn = ?').bind(String(a[0] || ''), tn).first(); if (!x) return true; if (x.uid !== u.id && !(big && !x.priv)) throw new UErr('غير مسموح');
    await db.batch([db.prepare('DELETE FROM trash WHERE id = ?').bind(String(a[0])), db.prepare('DELETE FROM gone WHERE tn = ? AND kind = ? AND id = ?').bind(tn, x.kind, x.rid)]); return true; }
  if (fn === 'achList' || fn === 'achPut' || fn === 'achDel') { const uid = String((fn === 'achPut' ? (a[0] || {}).uid : a[0]) || u.id); if (uid !== u.id) { const t = byId(C, uid); if (!(u.role === 'owner' || (xcan(C.X, u, 'achTeam') && can(u, 'team') && t && seeScope(u, t)))) throw new UErr('غير مسموح'); }
    if (fn === 'achList') return (await db.prepare('SELECT data FROM ach WHERE tn = ? AND uid = ?').bind(tn, uid).all()).results.map(x => JSON.parse(x.data || 'null')).filter(Boolean);
    if (fn === 'achPut') { const o = a[0] || {}; if (!o.k) throw new UErr('بيانات غير صالحة'); const d = J(o); if (d.length > 8000) throw new UErr('البيانات كبيرة جداً'); await db.prepare('INSERT INTO ach (tn, uid, k, data, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tn, uid, k) DO UPDATE SET data = excluded.data, at = excluded.at').bind(tn, uid, String(o.k), d, now).run(); return true; }
    await db.prepare('DELETE FROM ach WHERE tn = ? AND uid = ? AND k = ?').bind(tn, uid, String(a[1] || '')).run(); return true; }
  if (fn === 'xpGet') return { xp: C.X, hol: JSON.parse((await cfgGet(db, 'hol:' + tn)) || '[]'), org: JSON.parse((await cfgGet(db, 'org:' + tn)) || '{}') };
  if (fn === 'orgSet') { if (!big) throw new UErr('إعدادات الشركة للمالك والإدارة العليا فقط'); const o = a[0] && typeof a[0] === 'object' ? a[0] : {}; const d = J(o); if (d.length > 20000) throw new UErr('الإعدادات كبيرة جداً'); await cfgSet(db, 'org:' + tn, d); return true; }
  if (fn === 'diagLog') { const o = a[0] && typeof a[0] === 'object' ? a[0] : {}; await cfgSet(db, 'diag:' + tn, J(Object.assign({}, o, { at: now, by: u.id }))); return true; }
  if (fn === 'xpSet') { if (!(u.role === 'owner' || u.role === 'ceo')) throw new UErr('توزيع الصلاحيات للمالك والرئيس التنفيذي فقط'); const t = byId(C, String(a[0] || '')); if (!t || t.role === 'owner') throw new UErr('غير مسموح'); const m = Object.assign({}, C.X), o = {}; Object.entries(a[1] || {}).slice(0, 30).forEach(([k, v]) => o[String(k).slice(0, 20)] = !!v); m[t.id] = o; await cfgSet(db, 'xp:' + tn, J(m)); await audit(db, C, 'صلاحيات الصفحات', t.name, Object.keys(o).filter(k => o[k]).join('، ')); return true; }
  if (fn === 'holSet') { if (!big) throw new UErr('غير مسموح'); const L = (Array.isArray(a[0]) ? a[0] : []).filter(d => /^\d{4}-\d\d-\d\d$/.test(d)).slice(0, 200); await cfgSet(db, 'hol:' + tn, J(L)); await enqueue(db,C,'notificationConfig',tn,'notificationConfig155',[L]); return true; }
  throw new UErr('عملية غير معروفة'); }

// ---------- نقطة الدخول ----------
const OPEN = new Set(['setupStatus', 'setup', 'forgotPw', 'resetPw', 'signup', 'logErr', 'ext', 'extVerify']);
async function backofficeOp(db, C, fn, a) {
  const u = C.u, tn = C.tn;
  if (!(u.role === 'owner' || can(u, 'finance'))) throw new UErr('تحتاج صلاحية الأرقام المالية');
  if (fn === 'boList') {
    const rows = (await db.prepare('SELECT data FROM bo_transfers WHERE tn = ? ORDER BY updated_at DESC LIMIT 5000').bind(tn).all()).results;
    return rows.map(x => { try { return JSON.parse(x.data); } catch { return null; } }).filter(Boolean);
  }
  const input = Array.isArray(a[0]) ? a[0] : [a[0]], now = Date.now(), saved = [], stmts = [];
  if (!input.length || input.length > 100) throw new UErr('عدد السجلات غير صالح');
  for (const raw of input) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const id = String(o.id || '').slice(0, 80), to = String(o.to || '').trim().slice(0, 160), amount = Number(o.amount);
    const date = String(o.date || '').slice(0, 10);
    if (!id || !to || !Number.isFinite(amount) || amount <= 0 || o.projectId || o.project) throw new UErr('بيانات التحويل العام غير مكتملة');
    if (!['pending', 'paid', 'postponed', 'rejected', 'cancelled'].includes(o.status || 'pending')) throw new UErr('حالة التحويل غير صحيحة');
    if (date && !/^\d{4}-\d\d-\d\d$/.test(date)) throw new UErr('تاريخ التحويل غير صحيح');
    const status = o.status || 'pending', statusReason = String(o.statusReason || '').trim().slice(0, 500), postponedTo = String(o.postponedTo || '').slice(0, 10);
    if ((status === 'postponed' && (!statusReason || !postponedTo)) || (['rejected', 'cancelled'].includes(status) && !statusReason)) throw new UErr('اكتب سبب التأجيل أو الرفض والتاريخ المتوقع عند التأجيل');
    if (postponedTo && (!/^\d{4}-\d\d-\d\d$/.test(postponedTo) || new Date(postponedTo + 'T00:00:00.000Z').toISOString().slice(0, 10) !== postponedTo)) throw new UErr('تاريخ التأجيل غير صحيح');
    if (status === 'postponed' && postponedTo <= new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date())) throw new UErr('موعد التأجيل يجب أن يكون في المستقبل');
    const oldRow = await db.prepare('SELECT data FROM bo_transfers WHERE tn = ? AND id = ?').bind(tn, id).first();
    const old = oldRow ? JSON.parse(oldRow.data || '{}') : {};
    const paidDate = String(o.paidDate || '').slice(0, 10), day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
    if (status === 'paid' && (old.status !== 'paid' || paidDate !== String(old.paidDate || '') || Number(old.amount) !== amount) && (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate) || isNaN(Date.parse(paidDate)) || new Date(paidDate + 'T12:00:00Z').toISOString().slice(0, 10) !== paidDate || paidDate > day)) throw new UErr('راجع تاريخ الدفع الفعلي');
    const item = Object.assign({}, o, { id, to, amount, status, statusReason, postponedTo, date, paidDate: String(o.paidDate || '').slice(0, 10), method: String(o.method || '').slice(0, 40), reference: String(o.reference || '').slice(0, 100), note: String(o.note || '').slice(0, 1000), projectId: '', createdBy: old.createdBy || u.id, createdAt: old.createdAt || now, updatedBy: u.id, updatedAt: now });
    const data = J(item);
    if (data.length > 8000) throw new UErr('بيانات التحويل كبيرة جداً');
    stmts.push(db.prepare('INSERT INTO bo_transfers (tn, id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(tn, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').bind(tn, id, data, now));
    saved.push(item);
  }
  await db.batch(stmts);
  const action = saved.some(x => x.status === 'rejected') ? 'رفض تحويل خارجي' : saved.some(x => x.status === 'cancelled') ? 'إلغاء تحويل خارجي' : saved.some(x => x.status === 'postponed') ? 'تأجيل تحويل خارجي' : 'تحديث تحويل خارجي'; await audit(db, C, action, saved.length + ' سجل', saved.map(x => x.to + ' · ' + x.amount + ' · ' + (x.statusReason || x.status)).join('، ').slice(0, 500));
  return saved;
}
// v155: connection diagnostics and scoped recovery; never expose integration tokens.
async function integrationStatus155(env,C,fresh,bg){
 const db=env.DB,gt=await gtFor(db,C.tn,C.u.id),manager=C.u.role==='owner';
 const pending=await db.prepare('SELECT COUNT(*) n, MIN(at) oldest FROM outbox WHERE tn = ? AND uid = ? AND done = 0').bind(C.tn,C.u.id).first();
 const failures=await db.prepare('SELECT at, fn, tries, substr(err,1,200) error FROM outbox WHERE tn = ? AND uid = ? AND done = 0 AND err IS NOT NULL ORDER BY seq DESC LIMIT 8').bind(C.tn,C.u.id).all();
 let remote=null,error='';const ik='ist:'+C.tn+':'+C.u.id;
 // v286: حالة الربط من ذاكرة Cloudflare (10 دقائق) وتحديثها في الخلفية — كانت تنتظر Google نحو 3.2 ثانية عند كل فتح
 const pull=async()=>{const r=await gasCall(env,gt,'integrationStatus155',[]);if(r.ok){try{await cfgSet(db,ik,J({at:Date.now(),d:r.data}));}catch(e){}}return r;};
 let hit=null;if(gt&&!fresh){try{hit=JSON.parse(await cfgGet(db,ik)||'null');}catch(e){}}
 if(hit&&hit.d){remote=hit.d;if(Date.now()-hit.at>10*60000&&bg)bg(pull().catch(()=>{}));}
 else if(gt){try{const r=await pull();if(r.ok)remote=r.data;else error=r.error||'تعذر فحص الخدمة';}catch{error='تعذر الاتصال بخدمة الربط';}}
 return {googleSession:!!gt,pending:Number(pending?.n||0),oldest:pending?.oldest||null,failures:failures.results||[],remote,error,manager,needsLogin:!gt||/سجّل الدخول|انتهت الجلسة/.test(error)};
}
async function reconnect155(env,C,password){
 if(typeof password!=='string'||!password||password.length>256)throw new UErr('أدخل كلمة مرور حساب يومي');
 const db=env.DB,k='reconnect:'+C.tn+':'+C.u.id,n=await throttle(db,k,5);
 const r=await gasOpen(env,'login',[C.u.username,password]);
 if(!r.ok||!r.data?.token){await failTry(db,k,n);throw new UErr(r.error||'تعذر تجديد الاتصال');}
 const profile=await gasCall(env,r.data.token,'getAll',[]);
 if(!profile.ok)throw new UErr(profile.error||'تعذر التحقق من حساب الخدمة');
 if(profile.data?.me?.id!==C.u.id||((profile.data.ten&&profile.data.ten.id)||'')!==C.tn)throw new UErr('حساب الخدمة لا يطابق حساب يومي');
 await db.prepare('UPDATE sess2 SET gt = ?, gt_at = ? WHERE th = ? AND tn = ? AND uid = ?').bind(r.data.token,Date.now(),C.th,C.tn,C.u.id).run();
 await db.prepare('DELETE FROM ltry WHERE k = ?').bind(k).run();try{await cfgSet(db,'ist:'+C.tn+':'+C.u.id,null);}catch(e){}return {connected:true};
}

// v173 — تخصيص الواجهة والصور الشخصية: تُحفظ في Cloudflare مباشرة (لا تحتاج اتصال Google). مفاتيح cfg: ui:<tn>:<uid> و av:<tn>:<uid> و avv:<tn>
async function ui173(db, C, fn, a) { const tn = C.tn, u = C.u;
  if (fn === 'uiGet173') { const v = await cfgGet(db, 'ui:' + tn + ':' + u.id); return v ? JSON.parse(v) : null; }
  if (fn === 'uiSet173') { const o = a[0] && typeof a[0] === 'object' && !Array.isArray(a[0]) ? a[0] : null; if (!o) throw new UErr('بيانات الواجهة غير صالحة'); const d = J({ p: o, at: Date.now() }); if (d.length > 40000) throw new UErr('إعدادات الواجهة كبيرة جداً'); await cfgSet(db, 'ui:' + tn + ':' + u.id, d); return true; }
  if (fn === 'avatarSet173') { const uid = String(a[0] || u.id), img = a[1] ? String(a[1]) : '';
    if (uid !== u.id) { const t = byId(C, uid); if (!t || !canManage(u, t)) throw new UErr('غير مسموح بتغيير صورة هذا المستخدم'); }
    if (img && (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(img) || img.length > 30000)) throw new UErr('الصورة غير صالحة أو كبيرة جداً');
    await cfgSet(db, 'av:' + tn + ':' + uid, img || null); await cfgSet(db, 'avv:' + tn, Date.now());
    if (uid !== u.id) await audit(db, C, 'تغيير صورة مستخدم', (byId(C, uid) || {}).name || uid, ''); return true; }
  if (fn === 'nameSet173') { const uid = String(a[0] || u.id), nm = String(a[1] || '').replace(/\s+/g, ' ').trim();
    if (uid !== u.id) { const t = byId(C, uid); if (!t || !canManage(u, t)) throw new UErr('غير مسموح بتغيير اسم هذا المستخدم'); }
    if (nm && (nm.length < 2 || nm.length > 60 || /[<>]/.test(nm))) throw new UErr('الاسم يجب أن يكون من 2 إلى 60 حرفاً');
    await cfgSet(db, 'nm:' + tn + ':' + uid, nm || null); await audit(db, C, 'تغيير الاسم الظاهر', nm || '(الاسم الأصلي)', uid); await bump(db, tn); return { name: nm }; }
  if (fn === 'bannerGet177') { const n = Number(await cfgGet(db, 'bnn:' + tn)) || 0, ver = Number(await cfgGet(db, 'bnv:' + tn)) || 0; if (!n) return { v: ver, urls: [] }; let k = await cfgGet(db, 'bkt:' + tn); if (!k) return { v: ver, urls: [] };
    return { v: ver, urls: Array.from({ length: n }, (_, i) => '/api?bimg=' + k + '&i=' + i + '&v=' + ver) }; }
  if (fn === 'bannerSet177') { if (!(u.role === 'owner' || u.role === 'ceo')) throw new UErr('صور البانر للمالك والرئيس التنفيذي فقط');
    const L = (Array.isArray(a[0]) ? a[0] : []).slice(0, 6).map(String); if (L.some(x => !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(x) || x.length > 400000)) throw new UErr('صورة غير صالحة أو كبيرة جداً');
    let k = await cfgGet(db, 'bkt:' + tn); if (!k) { k = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); await cfgSet(db, 'bkt:' + tn, k); await cfgSet(db, 'bk:' + k, tn); }
    for (let i = 0; i < 6; i++) await cfgSet(db, 'bn:' + tn + ':' + i, L[i] || null); await cfgSet(db, 'bnn:' + tn, L.length); await cfgSet(db, 'bnv:' + tn, Date.now()); await audit(db, C, 'تحديث صور البانر', L.length + ' صور', ''); return { n: L.length }; }
  // v196 — توقيع المستخدم (صورة) يظهر تلقائياً في التقارير المطبوعة باسم المُعِد. مفاتيح cfg: sg:<tn>:<uid> و sgv:<tn>
  if (fn === 'sigSet196') { const uid = String(a[0] || u.id), img = a[1] ? String(a[1]) : '';
    if (uid !== u.id) { const t = byId(C, uid); if (!t || !canManage(u, t)) throw new UErr('غير مسموح بتغيير توقيع هذا المستخدم'); }
    if (img && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/=]+$/.test(img) || img.length > 80000)) throw new UErr('صورة التوقيع غير صالحة أو كبيرة جداً');
    await cfgSet(db, 'sg:' + tn + ':' + uid, img || null); await cfgSet(db, 'sgv:' + tn, Date.now());
    await audit(db, C, img ? 'حفظ توقيع' : 'حذف توقيع', (byId(C, uid) || u).name || uid, ''); return true; }
  if (fn === 'sigs196') { const ver = Number(await cfgGet(db, 'sgv:' + tn)) || 0, since = Number(a[0]) || 0; if (since && since >= ver) return { v: ver, same: true };
    const pre = 'sg:' + tn + ':', rows = (await db.prepare('SELECT k, v FROM cfg WHERE substr(k, 1, ?) = ?').bind(pre.length, pre).all()).results || [], m = {};
    rows.forEach(r => { if (r.v) m[r.k.slice(pre.length)] = r.v; }); return { v: ver, m }; }
  if (fn === 'avatars173') { const ver = Number(await cfgGet(db, 'avv:' + tn)) || 0, since = Number(a[0]) || 0; if (since && since >= ver) return { v: ver, same: true };
    const pre = 'av:' + tn + ':', rows = (await db.prepare('SELECT k, v FROM cfg WHERE substr(k, 1, ?) = ?').bind(pre.length, pre).all()).results || [], m = {};
    rows.forEach(r => { if (r.v) m[r.k.slice(pre.length)] = r.v; }); return { v: ver, m }; }
}

// ===================== v278: الاعتمادية — أخطاء الأجهزة، اللقطات الاحتياطية اليومية، أرشيف السجلات، صحة النظام =====================
const PMAX278 = 90000, PSOFT278 = 70000, PKEEP278 = 60, SNAP_KEEP278 = 14, SNAP_PART278 = 500000;
const boss278 = u => u.role === 'owner' || u.role === 'ceo';
// المشروع الذي يقترب من الحد: تُنقل أقدم قيود السجل وأحداث المتابعة إلى جدول parch (لا يُحذف شيء) ويبقى آخر 60 قيداً داخل المشروع
async function archive278(db, tn, p) {
  if (J(p).length <= PSOFT278) return 0; let moved = 0;
  for (const f of ['log', 'followEvents']) {
    const L = Array.isArray(p[f]) ? p[f] : null; if (!L || L.length <= PKEEP278) continue;
    const old = L.slice(0, L.length - PKEEP278), now = Date.now(), B = [];
    for (const x of old) { const s = J(x); B.push(db.prepare('INSERT OR IGNORE INTO parch (tn, pid, f, h, at, data) VALUES (?, ?, ?, ?, ?, ?)').bind(tn, String(p.id), f, (await sha(s)).slice(0, 32), now, s)); }
    await batchAll(db, B); p[f] = L.slice(L.length - PKEEP278);
    const c = await db.prepare('SELECT COUNT(*) n FROM parch WHERE tn = ? AND pid = ? AND f = ?').bind(tn, String(p.id), f).first();
    p.arch278 = Object.assign({}, p.arch278 || {}, { [f]: Number(c && c.n || 0), at: now }); moved += old.length;
    if (J(p).length <= PSOFT278) break; }
  return moved; }
// نسخة كاملة من بيانات المساحة (نص JSON) — دون بصمات كلمات المرور
const SECRET278 = /^(pw|pwh|pass|password|hash|salt|pin|token|gt)$/i;
async function dump278(db, tn) {
  const q = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
  const raw = async t => '[' + (await q(`SELECT data FROM ${t} WHERE tn = ?`, tn)).map(r => r.data).join(',') + ']';
  const users = (await q('SELECT data FROM users WHERE tn = ?', tn)).map(r => { const u = JSON.parse(r.data); Object.keys(u).forEach(k => { if (SECRET278.test(k)) delete u[k]; }); return u; });
  const cfg = (await q("SELECT k, v FROM cfg WHERE k LIKE ? OR k LIKE ?", '%:' + tn, '%:' + tn + ':%')).filter(r => !/^(lf|li|rq274|rec|bk|bn|snap|ver|cut):/.test(r.k));
  const ten = await db.prepare('SELECT data FROM tenants WHERE id = ?').bind(tn).first();
  return '{"v":"v278","tn":' + J(tn) + ',"at":' + Date.now() + ',"date":' + J(today()) + ',"tenant":' + (ten && ten.data || 'null')
    + ',"items":' + await raw('items') + ',"projects":' + await raw('projects') + ',"contacts":' + await raw('contacts') + ',"bo_transfers":' + await raw('bo_transfers')
    + ',"users":' + J(users) + ',"notes":' + J(await q('SELECT owner, date, text, updated_at FROM notes WHERE tn = ?', tn))
    + ',"trash":' + J(await q('SELECT id, kind, rid, title, data, uid, uname, priv, at FROM trash WHERE tn = ?', tn))
    + ',"ach":' + J(await q('SELECT uid, k, data, at FROM ach WHERE tn = ?', tn)) + ',"gone":' + J(await q('SELECT kind, id, at FROM gone WHERE tn = ?', tn))
    + ',"parch":' + J(await q('SELECT pid, f, h, at, data FROM parch WHERE tn = ?', tn)) + ',"cfg":' + J(cfg)
    + ',"audit":' + J(await q('SELECT at, by, byName, action, target, details FROM audit WHERE tn = ? ORDER BY at DESC LIMIT 3000', tn)) + '}'; }
const snapSeen278 = new Map();
async function snap278(env, tn, force) { const db = env.DB, d = today();
  if (!force) { if (snapSeen278.get(tn) === d) return null; snapSeen278.set(tn, d); if (await db.prepare('SELECT 1 x FROM snap WHERE tn = ? AND d = ? LIMIT 1').bind(tn, d).first()) return null; }
  const s = await dump278(db, tn), n = Math.max(1, Math.ceil(s.length / SNAP_PART278)), now = Date.now(), B = [db.prepare('DELETE FROM snap WHERE tn = ? AND d = ?').bind(tn, d)];
  for (let i = 0; i < n; i++) B.push(db.prepare('INSERT INTO snap (tn, d, part, parts, at, size, body) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(tn, d, i, n, now, s.length, s.slice(i * SNAP_PART278, (i + 1) * SNAP_PART278)));
  await db.batch(B);
  const old = (await db.prepare('SELECT DISTINCT d FROM snap WHERE tn = ? ORDER BY d DESC').bind(tn).all()).results.slice(SNAP_KEEP278);
  for (const r of old) await db.prepare('DELETE FROM snap WHERE tn = ? AND d = ?').bind(tn, r.d).run();
  if (env.BAK) { try { await env.BAK.put('yawmi/' + (tn || 'main') + '/' + d + '.json', s, { httpMetadata: { contentType: 'application/json; charset=utf-8' } }); await cfgSet(db, 'snap:r2:' + tn, now); } catch (e) { await log(db, tn, '', 'err:bak-r2', 0, 0, e.message || e); } }
  await db.prepare('DELETE FROM cerr WHERE tn = ? AND at < ?').bind(tn, now - 30 * 864e5).run();
  return { d, size: s.length, parts: n }; }
async function snapGet278(db, tn, d) { const L = (await db.prepare('SELECT body FROM snap WHERE tn = ? AND d = ? ORDER BY part').bind(tn, String(d)).all()).results; if (!L.length) throw new UErr('لا توجد نسخة بهذا التاريخ'); return L.map(r => r.body).join(''); }
const OPS278 = new Set(['cerr278', 'cerrList278', 'cerrClear278', 'health278', 'snapList278', 'snapGet278', 'backupNow278', 'parchGet278', 'restoreRec278', 'snapFind278']);
async function ops278(env, C, fn, a) { const db = env.DB, tn = C.tn, u = C.u;
  if (fn === 'cerr278') { const L = Array.isArray(a[0]) ? a[0].slice(0, 20) : [], now = Date.now(), B = [];
    for (const e of L) { if (!e || typeof e !== 'object') continue; const msg = String(e.msg || '').slice(0, 500); if (!msg) continue;
      const src = String(e.src || '').slice(0, 300), ver = String(e.ver || '').slice(0, 40), h = (await sha(msg + '|' + src + '|' + ver)).slice(0, 32);
      B.push(db.prepare('INSERT INTO cerr (tn, h, uid, at, first_at, n, ver, msg, src, stack, ua, page) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tn, h) DO UPDATE SET n = cerr.n + excluded.n, at = excluded.at, uid = excluded.uid, page = excluded.page, ua = excluded.ua')
        .bind(tn, h, u.id, now, now, Math.max(1, Math.min(100, Number(e.n) || 1)), ver, msg, src, String(e.stack || '').slice(0, 1500), String(e.ua || '').slice(0, 200), String(e.page || '').slice(0, 40))); }
    if (B.length) await batchAll(db, B); return B.length; }
  if (fn === 'parchGet278') { if (!(boss278(u) || can(u, 'projects'))) throw new UErr('تحتاج صلاحية المشاريع');
    const L = (await db.prepare('SELECT f, data FROM parch WHERE tn = ? AND pid = ?').bind(tn, String(a[0] || '')).all()).results, o = { log: [], followEvents: [] };
    L.forEach(r => { try { (o[r.f] = o[r.f] || []).push(JSON.parse(r.data)); } catch (e) {} }); Object.values(o).forEach(x => x.sort((p, q) => String(p && p.date || '').localeCompare(String(q && q.date || '')))); return o; }
  if (!boss278(u)) throw new UErr('صحة النظام والنسخ الاحتياطية للمالك والرئيس التنفيذي فقط');
  if (fn === 'cerrList278') { const L = (await db.prepare('SELECT h, uid, at, first_at, n, ver, msg, src, stack, ua, page FROM cerr WHERE tn = ? ORDER BY at DESC LIMIT 200').bind(tn).all()).results; L.forEach(r => { r.uname = (byId(C, r.uid) || {}).name || ''; }); return L; }
  if (fn === 'cerrClear278') { if (a[0]) await db.prepare('DELETE FROM cerr WHERE tn = ? AND h = ?').bind(tn, String(a[0])).run(); else await db.prepare('DELETE FROM cerr WHERE tn = ?').bind(tn).run(); return true; }
  if (fn === 'snapList278') return (await db.prepare('SELECT d, MAX(size) size, MAX(parts) parts, MAX(at) at FROM snap WHERE tn = ? GROUP BY d ORDER BY d DESC').bind(tn).all()).results;
  if (fn === 'snapGet278') return await snapGet278(db, tn, a[0]);
  if (fn === 'restoreRec278') { // استرجاع سجل واحد (مهمة/مشروع/جهة اتصال) كما كان في لقطة يوم محدد — للمالك فقط، ويُسجَّل في سجل التدقيق
    if (u.role !== 'owner') throw new UErr('الاسترجاع من النسخ الاحتياطية للمالك فقط');
    const kind = String(a[1] || ''), id = String(a[2] || ''), T = { item: 'items', project: 'projects', contact: 'contacts' }[kind]; if (!T || !id) throw new UErr('حدّد نوع السجل ورقمه');
    const B = JSON.parse(await snapGet278(db, tn, a[0])), o = (B[T] || []).find(x => x && String(x.id) === id); if (!o) throw new UErr('السجل غير موجود في نسخة ' + a[0]);
    const now = Date.now(); o.updatedAt = now; o.updatedBy = u.id;
    if (kind === 'item') await upItem(db, tn, o, now).run(); else if (kind === 'project') await upProj(db, tn, o, now).run(); else await upCont(db, tn, o, now).run();
    await db.prepare('DELETE FROM gone WHERE tn = ? AND kind = ? AND id = ?').bind(tn, kind, id).run();
    await enqueue(db, C, kind, id, kind === 'item' ? 'saveItem' : kind === 'project' ? 'saveProject' : 'saveContact', kind === 'project' ? [o, 0, true] : [o]);
    await audit(db, C, 'استرجاع من نسخة احتياطية', (o.title || o.name || id), 'نسخة ' + a[0]); await bump(db, tn); return { ok: true, name: o.title || o.name || id }; }
  if (fn === 'snapFind278') { // البحث داخل لقطة عن سجلات بالاسم — لاختيار ما يُسترجَع
    const B = JSON.parse(await snapGet278(db, tn, a[0])), s = String(a[1] || '').trim(), R = [];
    for (const [kind, T] of [['item', 'items'], ['project', 'projects'], ['contact', 'contacts']]) for (const x of B[T] || []) { const nm = String(x.title || x.name || ''); if (!s || nm.includes(s)) R.push({ kind, id: x.id, name: nm, upd: x.updatedAt || 0 }); }
    return R.slice(0, 80); }
  if (fn === 'backupNow278') { const r = await snap278(env, tn, true); await audit(db, C, 'نسخة احتياطية يدوية', r.d, String(r.size)); return await snapGet278(db, tn, r.d); }
  if (fn === 'health278') { const c = async (sql, ...b) => Number(((await db.prepare(sql).bind(...b).first()) || {}).n || 0), d24 = Date.now() - 864e5;
    const big = (await db.prepare('SELECT id, name, length(data) n FROM projects WHERE tn = ? ORDER BY n DESC LIMIT 8').bind(tn).all()).results;
    return { ver: 'v278', at: Date.now(), r2: !!env.BAK, r2At: Number(await cfgGet(db, 'snap:r2:' + tn) || 0), max: PMAX278, soft: PSOFT278,
      items: await c('SELECT COUNT(*) n FROM items WHERE tn = ?', tn), projects: await c('SELECT COUNT(*) n FROM projects WHERE tn = ?', tn), contacts: await c('SELECT COUNT(*) n FROM contacts WHERE tn = ?', tn), users: await c('SELECT COUNT(*) n FROM users WHERE tn = ?', tn),
      pending: await c('SELECT COUNT(*) n FROM outbox WHERE done = 0 AND tn = ?', tn), outErr24: await c('SELECT COUNT(*) n FROM outbox WHERE tn = ? AND err IS NOT NULL AND at > ?', tn, d24),
      lastOutErr: ((await db.prepare('SELECT err FROM outbox WHERE tn = ? AND err IS NOT NULL ORDER BY seq DESC LIMIT 1').bind(tn).first()) || {}).err || '',
      lastSync: Number(((await db.prepare('SELECT MAX(at) n FROM sync_log WHERE ok = 1 AND tn = ?').bind(tn).first()) || {}).n || 0),
      srvErr24: await c('SELECT COUNT(*) n FROM sync_log WHERE ok = 0 AND tn = ? AND at > ?', tn, d24),
      srvErrs: (await db.prepare('SELECT at, fn, substr(err, 1, 200) err FROM sync_log WHERE ok = 0 AND tn = ? ORDER BY at DESC LIMIT 8').bind(tn).all()).results,
      cerr24: await c('SELECT COUNT(*) n FROM cerr WHERE tn = ? AND at > ?', tn, d24), cerrAll: await c('SELECT COUNT(*) n FROM cerr WHERE tn = ?', tn),
      gas: !!(C.s.gt || await gtFor(db, tn, u.id)), snaps: (await db.prepare('SELECT d, MAX(size) size, MAX(at) at FROM snap WHERE tn = ? GROUP BY d ORDER BY d DESC').bind(tn).all()).results,
      big: big.map(r => ({ id: r.id, name: r.name, n: r.n })), arch: (await db.prepare('SELECT pid, COUNT(*) n FROM parch WHERE tn = ? GROUP BY pid').bind(tn).all()).results }; }
  throw new UErr('أمر غير معروف'); }
const WRITES = new Set(['recordMeetingOutcome','saveItem', 'deleteItem', 'saveProject', 'deleteProject', 'saveContact', 'deleteContact', 'saveNote', 'saveMat', 'addUser', 'updateUser', 'deleteUser', 'restoreTenant', 'setPrivPin', 'trashDel', 'xpSet', 'boSave']);
const TREAD = new Set(['sigs196', 'bannerGet177', 'nameSet173', 'uiGet173', 'uiSet173', 'avatarSet173', 'avatars173', 'getMat', 'getAll', 'getSince', 'listUsers', 'listAudit', 'listIdeas', 'lockPriv', 'unlockPriv', 'logout', 'trashList', 'achList', 'xpGet', 'todoStatus', 'health', 'boList', 'integrationStatus155', 'reconnect155', 'retryIntegrations155', 'integrationStatus155', 'reconnect155', 'retryIntegrations155', 'integrationStatus155', 'reconnect155', 'retryIntegrations155', 'integrationStatus155', 'reconnect155', 'retryIntegrations155', 'integrationStatus155', 'reconnect155', 'retryIntegrations155', 'integrationStatus155', 'reconnect155', 'retryIntegrations155', 'integrationStatus155', 'reconnect155', 'retryIntegrations155']);
export async function onRequestPost({ request, env, waitUntil }) {
  const body = await request.text(); const t0 = Date.now(); const db = env.DB; let req = {}; try { req = JSON.parse(body); } catch (e) {}
  const fn = String(req.fn || ''), a = Array.isArray(req.args) ? req.args : [];
  if (!db) return fail('قاعدة البيانات غير مربوطة');
  try {
    await init(db);
    if (fn === 'buildInfo') return ok({version:'v287'});
    if (fn === 'shareReq274') { // v274: طلب رخصة البناء من رابط العميل — عام، بالرمز السري فقط، وحين يفعّله المكتب (p.share.req)
      const tok = String(a[0] || ''), d0 = a[1] && typeof a[1] === 'object' ? a[1] : null;
      if (!/^[a-f0-9]{24,64}$/.test(tok) || !d0) return fail('الرابط غير صالح');
      const r = await db.prepare("SELECT tn, id, data, updated_at FROM projects WHERE json_extract(data, '$.share.tok') = ?").bind(tok).first(); const p = r ? JSON.parse(r.data) : null;
      if (!p || !p.share || p.share.off || !p.share.req) return fail('الرابط لا يستقبل الطلبات — تواصل مع المكتب');
      const ip = request.headers.get('CF-Connecting-IP') || '', rk = 'rq274:' + (await sha(ip + '|' + tok)), last = Number(await cfgGet(db, rk) || 0);
      if (Date.now() - last < 20000) return fail('أُرسل الطلب للتو — انتظر قليلاً ثم أعد المحاولة');
      const K = ['nm','mob','em','rt','city','dist','plot','area','land','map','pt','fl','bs','use','comp','maj','kit','fac','prevd','prevp','link','note'], d = {};
      K.forEach(k => { if (d0[k] != null && String(d0[k]).trim()) d[k] = String(d0[k]).replace(/[<>]/g, '').trim().slice(0, k === 'comp' || k === 'note' ? 1500 : 300); });
      d.docs = {}; ['deed','survey','soil','dwg','pics'].forEach(k => { if (d0.docs && d0.docs[k]) d.docs[k] = 1; });
      if (!d.nm || !d.mob || !d.area || !d.pt || !d0.ok) return fail('أكمل الحقول الإلزامية ووافق على استخدام البيانات');
      if (d.link && !/^https?:\/\//i.test(d.link)) delete d.link; if (d.map && !/^https?:\/\//i.test(d.map)) d.map = d.map.slice(0, 80);
      await cfgSet(db, rk, Date.now());
      const now = Date.now(), prev = p.cReq, n = prev && prev.n || ('PR-' + String(now).slice(-6)), dt = today();
      p.cReq = { n, at: now, date: dt, v: (prev && prev.v || 0) + 1, d, seen: false };
      p.log = (p.log || []).concat([{ date: dt, kind: 'طلب العميل', subject: (prev ? 'تحديث' : 'استلام') + ' بيانات طلب الرخصة من رابط العميل', details: 'رقم الطلب ' + n }]);
      if (p.share.data) p.share.data.rq = { n, date: dt, v: p.cReq.v, d };
      p.updatedAt = now; if (J(p).length > 90000) return fail('تعذّر حفظ الطلب — تواصل مع المكتب');
      const up = await db.prepare('UPDATE projects SET data = ?, updated_at = ? WHERE tn = ? AND id = ? AND updated_at = ?').bind(J(p), now, r.tn, String(p.id), r.updated_at).run();
      if (!up.meta || !up.meta.changes) return fail('حاول مرة أخرى بعد لحظات');
      await bump(db, r.tn); return ok({ n, v: p.cReq.v }); }
    if (fn === 'login') { const r = await login(env, a[0], a[1], waitUntil, request.headers.get('CF-Connecting-IP')); if (a[2] && r && r.token) { try { await env.DB.prepare('UPDATE sess2 SET rem = 1 WHERE th = ?').bind(await sha('yw|' + r.token)).run(); } catch (e) {} } return ok(r); }
    if (OPEN.has(fn)) { // تمرير إلى Google ثم تبنّي الجلسة إن عادت بجلسة
      const r = await gasOpen(env, fn, a); if (!r.ok) return fail(r.error || 'تعذّر التنفيذ');
      if ((fn === 'setup' || fn === 'resetPw' || fn === 'signup') && r.data && r.data.token) return ok(await adoptGoogle(env, r.data, fn === 'resetPw' ? a[2] : fn === 'setup' ? a[2] : (a[0] || {}).password));
      return ok(r.data); }
    const th = req.t ? await sha('yw|' + req.t) : '';
    let C = await ctxOf(db, th);
    if (!C && req.t) { // جلسة قديمة من Google (قبل v111): تُنقل تلقائياً دون إعادة الدخول
      const o = await db.prepare('SELECT tn, uid FROM ss WHERE th = ?').bind(th).first();
      if (o) { const g = await gasCall(env, req.t, 'getAll', []).catch(() => null); if (g && g.ok) { const d = g.data, tn = (d.ten && d.ten.id) || ''; const cut = (await cfgGet(db, 'cut:' + tn)) || (await cfgGet(db, 'native:' + tn)) === '1'; await importFrom(db, tn, d, d.me.id, !cut); if (!cut) await cfgSet(db, 'cut:' + tn, Date.now());
        await db.prepare('INSERT OR REPLACE INTO sess2 (th, tn, uid, exp, last, pv, gt, gt_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(th, tn, d.me.id, Date.now() + SESSION_DAYS * 864e5, Date.now(), d.priv && d.priv.open && d.priv.pin ? Date.now() + PRIV_MIN * 60000 : 0, req.t, Date.now()).run(); C = await ctxOf(db, th); } } }
    if (!C) return fail(fn === 'logout' ? 'ok' : 'انتهت الجلسة — سجّل الدخول مرة أخرى');
    waitUntil(snap278(env, C.tn).catch(async e => { try { await log(db, C.tn, '', 'err:snap278', 0, 0, e.message || e); } catch (x) {} })); // v278: لقطة احتياطية يومية (مرة واحدة يومياً لكل مساحة)
    if (OPS278.has(fn)) return ok(await ops278(env, C, fn, a));
    if (fn === 'logout') { await db.prepare('DELETE FROM sess2 WHERE th = ?').bind(th).run(); if (C.s.gt) waitUntil(gasCall(env, C.s.gt, 'logout', []).catch(() => {})); return ok(true); }
    if (C.ro && !TREAD.has(fn)) return fail('انتهت الفترة التجريبية — الحساب الآن للعرض فقط. بياناتك محفوظة كما هي، وتواصل معنا لتفعيل الاشتراك');
    if (fn === 'integrationStatus155') return ok(await integrationStatus155(env,C,!!a[0],waitUntil));
    if (fn === 'reconnect155') return ok(await reconnect155(env,C,a[0]));
    if (fn === 'retryIntegrations155') { await drain(env,15000); return ok(await integrationStatus155(env,C,true,waitUntil)); }
    if (fn === 'repairNotifications155') { if(C.u.role!=='owner') return fail('هذه العملية للمالك فقط'); const gt=await gtFor(db,C.tn,C.u.id); if(!gt)return fail('جدّد اتصال حساب يومي أولاً'); await gasCall(env,gt,'notificationConfig155',[JSON.parse(await cfgGet(db,'hol:'+C.tn)||'[]')]); const r=await gasCall(env,gt,fn,[]);return r.ok?ok(r.data):fail(r.error); }
    if (fn === 'cfNative') { if (C.u.role !== 'owner') return fail('هذه العملية للمالك فقط'); await cfgSet(db, 'native:' + C.tn, a[0] ? '1' : '0'); await log(db, C.tn, C.u.id, 'cfNative:' + (a[0] ? 'on' : 'off'), 1, 0, null); return ok({ native: !!a[0] }); }
    if (fn === 'sigSet196' || fn === 'sigs196' || fn === 'uiGet173' || fn === 'uiSet173' || fn === 'avatarSet173' || fn === 'avatars173' || fn === 'nameSet173' || fn === 'bannerGet177' || fn === 'bannerSet177') return ok(await ui173(db, C, fn, a));
    const native = C.native !== undefined ? C.native : await nativeOn(db, C.tn); let data, done = true;
    try {
      if (TRASH.has(fn)) data = await trashOp(db, C, fn, a);
      else if (fn === 'boList' || fn === 'boSave') data = await backofficeOp(db, C, fn, a);
      else if (!native) done = false;
      else if (fn === 'getAll') data = await nGetAll(env, C);
      else if (fn === 'getSince') { const sn = Number(a[0]) || 0; data = sn && Date.now() - sn < 7 * 864e5 ? await nGetAll(env, C, sn) : await nGetAll(env, C); }
      else if (fn === 'recordMeetingOutcome') data = await nRecordMeetingOutcome152(env,C,a[0]);
      else if (fn === 'saveItem') data = await nSaveItem(env, C, a[0]);
      else if (fn === 'deleteItem') data = await nDeleteItem(env, C, a[0]);
      else if (fn === 'saveProject') data = await nSaveProject(env, C, a[0], a[1], a[2]);
      else if (fn === 'deleteProject') data = await nDelete(env, C, 'project', a[0]);
      else if (fn === 'saveContact') data = await nSaveContact(env, C, a[0]);
      else if (fn === 'deleteContact') data = await nDelete(env, C, 'contact', a[0]);
      else if (fn === 'saveNote') { await upNote(db, C.tn, C.u.id, String(a[0]), a[1], Date.now()).run(); await enqueue(db, C, 'note', C.u.id + ':' + a[0], 'saveNote', a); data = true; }
      else if (fn === 'getMat') { const v = await cfgGet(db, 'mat:' + C.tn); if (v != null) data = JSON.parse(v); else { const gt = C.s.gt || await gtFor(db, C.tn, C.u.id); const r = gt ? await gasCall(env, gt, 'getMat', []).catch(() => null) : null; data = r && r.ok ? r.data || {} : {}; await cfgSet(db, 'mat:' + C.tn, J(data)); } }
      else if (fn === 'saveMat') { if (C.u.role !== 'owner' && !can(C.u, 'projectsEdit')) throw new UErr('تعديل الأسعار متاح للمالك ومن يملك صلاحية تعديل المشاريع'); const d = a[0] && typeof a[0] === 'object' ? a[0] : {}; await cfgSet(db, 'mat:' + C.tn, J(d)); await enqueue(db, C, 'mat', '', 'saveMat', [d]); data = d; }
      else if (['listUsers', 'addUser', 'updateUser', 'deleteUser'].includes(fn)) data = await nUsersOp(env, C, fn, a);
      else if (['setPrivPin', 'unlockPriv', 'lockPriv'].includes(fn)) data = await nPriv(env, C, fn, a);
      else if (fn === 'listAudit') data = await nAudit(env, C, a[0]);
      else done = false;
    } catch (e) { if (e instanceof UErr) { if (WRITES.has(fn)) { try { await log(db, C.tn, C.u.id, 'reject:' + fn, 0, Date.now() - t0, e.message); } catch (x) {} } return fail(e.message); } throw e; } // v287: كل حفظ مرفوض يُسجَّل بسببه
    if (done) { const ver = WRITES.has(fn) ? await bump(db, C.tn) : 0;
      waitUntil((async () => { try { await drain(env, 20000); const rk = 'rec:' + C.tn + ':' + C.u.id, last = Number(await cfgGet(db, rk) || 0); if (Date.now() - last > RECONCILE_MIN * 60000) { await cfgSet(db, rk, Date.now()); await reconcile(env, C); }
          else if (C.s.gt && Date.now() - (C.s.gt_at || 0) > KEEPALIVE_MIN * 60000) { await db.prepare('UPDATE sess2 SET gt_at = ? WHERE th = ?').bind(Date.now(), th).run(); await gasCall(env, C.s.gt, 'todoStatus', []).catch(() => {}); } } catch (e) { try { await log(db, C.tn, C.u.id, 'bg:' + fn, 0, 0, e.message || e); } catch (x) {} } })());
      return ok(data, ver); }
    // خدمات Google فقط (Drive، Notability، To Do، البريد، الأفكار، المشتركون…) — بجلسة Google الخاصة بالمستخدم
    // v284.1: حالة To Do تُقرأ من ذاكرة مؤقتة (5 دقائق) بدل انتظار Google في كل مرة (كانت تستغرق 1.5–2.7 ثانية)
    const tdk = 'tds:' + C.tn + ':' + C.u.id;
    if (fn === 'todoStatus') { try { const o = JSON.parse(await cfgGet(db, tdk) || 'null'); if (o && Date.now() - o.at < 5 * 60000) return ok(o.d); } catch (e) {} }
    // v286: قائمة ملاحظات Notability من ذاكرة Cloudflare فوراً، وتُحدَّث في الخلفية بعد 10 دقائق (كانت تنتظر Google نحو 2.3 ثانية). التحديث اليدوي (force) يذهب إلى Google مباشرة
    const nbk = 'nbl:' + C.tn + ':' + C.u.id;
    if (fn === 'listNotes' && !a[0]) { try { const o = JSON.parse(await cfgGet(db, nbk) || 'null'); if (o && o.d) { if (Date.now() - o.at > 10 * 60000) { const g2 = C.s.gt || await gtFor(db, C.tn, C.u.id); if (g2) waitUntil((async () => { try { const r2 = await gasCall(env, g2, 'listNotes', []); if (r2.ok) await cfgSet(db, nbk, J({ at: Date.now(), d: r2.data })); } catch (e) {} })()); } return ok(o.d); } } catch (e) {} }
    const gt = C.s.gt || await gtFor(db, C.tn, C.u.id);
    if (!gt) return fail('خدمات Google (Drive، To Do، Notability…) تحتاج تسجيل الدخول مرة أخرى لتفعيلها');
    let r; try { r = await gasCall(env, gt, fn, a); } catch (e) { return fail('تعذّر الاتصال بخدمات Google — حاول مرة أخرى'); }
    if (!r.ok && /سجّل الدخول|انتهت الجلسة/.test(r.error || '')) { await db.prepare('UPDATE sess2 SET gt = NULL WHERE gt = ?').bind(gt).run(); return fail('انتهت جلسة خدمات Google — سجّل الخروج ثم الدخول لتجديدها'); }
    if(r.ok && ['todoNow','todoPoll'].includes(fn)) await reconcile(env,C);
    if (r.ok && fn === 'listNotes') { try { await cfgSet(db, nbk, J({ at: Date.now(), d: r.data })); } catch (e) {} } else if (r.ok && /^(setNoteFolder|saveNote)/.test(fn)) { try { await cfgSet(db, nbk, null); } catch (e) {} }
    if (r.ok && fn === 'todoStatus') { try { await cfgSet(db, tdk, J({ at: Date.now(), d: r.data })); } catch (e) {} } else if (/^todo/i.test(fn)) { try { await cfgSet(db, tdk, null); } catch (e) {} } // أي عملية To Do أخرى تُلغي الذاكرة المؤقتة
    if (r.ok && fn === 'restoreTenant') waitUntil((async () => { try { const g = await gasCall(env, gt, 'getAll', []); if (g.ok) await importFrom(db, C.tn, g.data, C.u.id, true); } catch (e) {} })());
    return new Response(J(r), { headers: H });
  } catch (e) { if (e instanceof UErr) return fail(e.message); try { await log(db, '', '', 'err:' + fn, 0, Date.now() - t0, e.message || e); } catch (x) {} return fail('خطأ في الخادم — حاول مرة أخرى'); }
}
export async function onRequestGet({ request, env }) { // حالة الخادم؛ ورقم إصدار البيانات (?v=1) لمزامنة الأجهزة عبر Authorization
  const o = { ok: true, gateway: true, d1: !!env.DB, v3: 1 }; const url = new URL(request.url), auth = request.headers.get('Authorization') || '', m = /^Bearer\s+([^\s]+)$/i.exec(auth), t = m ? m[1] : '';
  if (!env.DB) return new Response(J(o), { headers: H });
  try { const db = env.DB; await init(db); const th = t ? await sha('yw|' + t) : '';
    const bim = url.searchParams.get('bimg'); if (bim != null) { // v177: صور البانر (مفتاح عشوائي لكل مساحة، تخزين مؤقت طويل)
      const k = String(bim), i = Number(url.searchParams.get('i')); if (!/^[a-f0-9]{32}$/.test(k) || !(i >= 0 && i < 6)) return new Response('', { status: 404 });
      const tn = await cfgGet(db, 'bk:' + k); if (tn == null) return new Response('', { status: 404 }); const v = await cfgGet(db, 'bn:' + tn + ':' + i); const mm = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(v || ''); if (!mm) return new Response('', { status: 404 });
      const bin = Uint8Array.from(atob(mm[2]), c => c.charCodeAt(0)); return new Response(bin, { headers: { 'content-type': mm[1], 'cache-control': 'public, max-age=31536000, immutable', 'x-yw-gw': '1' } }); }
    const shr = url.searchParams.get('share'); if (shr != null) { // v129: صفحة حالة المشروع للعميل (للعرض فقط)
      if (!/^[a-f0-9]{24,64}$/.test(shr)) return new Response(J({ ok: false, error: 'الرابط غير صالح' }), { headers: H });
      const r = await db.prepare("SELECT data FROM projects WHERE json_extract(data, '$.share.tok') = ?").bind(shr).first(); const p = r ? JSON.parse(r.data) : null;
      if (!p || !p.share || p.share.off || !p.share.data) return new Response(J({ ok: false, error: 'الرابط غير صالح أو أُوقف' }), { headers: H });
      return new Response(J({ ok: true, data: p.share.data }), { headers: H }); }
    if (url.searchParams.get('v')) { const q = th ? await db.prepare("SELECT s.tn tn, (SELECT v FROM cfg WHERE k = 'ver:' || s.tn) v FROM sess2 s WHERE s.th = ?").bind(th).first() : null; if (q) return new Response(J({ ok: true, ver: Number(q.v || 0) }), { headers: H });
      const o2 = th ? await db.prepare('SELECT tn FROM ss WHERE th = ?').bind(th).first() : null; return new Response(J({ ok: true, ver: o2 ? Number(await cfgGet(db, 'ver:' + (o2.tn || '')) || 0) : null }), { headers: H }); }
    const s = th ? (await db.prepare('SELECT tn, uid FROM sess2 WHERE th = ?').bind(th).first() || await db.prepare('SELECT tn, uid FROM ss WHERE th = ?').bind(th).first()) : null;
    if (s) { const tn = s.tn || '', c = async q => (await db.prepare(q).bind(tn).first()).n; o.lastSync = (await db.prepare('SELECT MAX(at) n FROM sync_log WHERE ok = 1 AND tn = ?').bind(tn).first()).n; // v278: كل مساحة ترى سجلها فقط
      Object.assign(o, { native: await nativeOn(db, tn), cut: Number(await cfgGet(db, 'cut:' + tn) || 0), items: await c('SELECT COUNT(*) n FROM items WHERE tn = ?'), projects: await c('SELECT COUNT(*) n FROM projects WHERE tn = ?'), contacts: await c('SELECT COUNT(*) n FROM contacts WHERE tn = ?'), users: await c('SELECT COUNT(*) n FROM users WHERE tn = ?'),
        migrated: await c('SELECT COUNT(*) n FROM auth WHERE tn = ?'), pending: await c('SELECT COUNT(*) n FROM outbox WHERE done = 0 AND tn = ?'), sentOk: await c('SELECT COUNT(*) n FROM outbox WHERE done = 1 AND err IS NULL AND tn = ?'),
        lastErr: ((await db.prepare('SELECT err FROM outbox WHERE tn = ? AND err IS NOT NULL ORDER BY seq DESC LIMIT 1').bind(tn).first()) || {}).err || null,
        errors24h: (await db.prepare('SELECT COUNT(*) n FROM sync_log WHERE ok = 0 AND tn = ? AND at > ?').bind(tn, Date.now() - 864e5).first()).n,
        recentErrors: (await db.prepare('SELECT at, fn, substr(err, 1, 160) err FROM sync_log WHERE ok = 0 AND tn = ? ORDER BY at DESC LIMIT 4').bind(tn).all()).results }); } } catch (e) { o.err = String(e.message || e); }
  return new Response(J(o), { headers: H }); }
