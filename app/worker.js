// Marketpluse darslik: kirish nazorati. Kalit -> so'rov -> admin ruxsati -> dars.
import { DurableObject } from "cloudflare:workers";

const COURSES = { fx: "Forex", st: "Aksiya", cr: "Kripto" };
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const esc = s => String(s ?? "").replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
async function hmac(key, text) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? enc.encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(text));
}
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Telegram imzosini tekshiradi: soxta foydalanuvchi o'tmaydi
async function whoami(init, env) {
  if (!init || init.length > 8000) return null;
  const p = new URLSearchParams(init), hash = p.get("hash"); p.delete("hash");
  const text = [...p].map(([k, v]) => k + "=" + v).sort().join("\n");
  const want = hex(await hmac(await hmac("WebAppData", env.BOT_TOKEN), text));
  if (!same(want, hash || "")) return null;
  if (Date.now() / 1000 - Number(p.get("auth_date")) > 48 * 3600) return null;
  try { const u = JSON.parse(p.get("user")); return u && u.id ? u : null; } catch { return null; }
}
async function tg(env, method, body) {
  try {
    const r = await fetch((env.TG_API || "https://api.telegram.org") + "/bot" + env.BOT_TOKEN + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return await r.json();
  } catch (e) { return { ok: false, description: "network" }; }
}
const list = cs => cs.map(c => COURSES[c]).join(", ");
const openBtn = url => ({ inline_keyboard: [[{ text: "📚 Darslikni ochish", web_app: { url } }]] });

export class Baza extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env); this.q = (s, ...a) => ctx.storage.sql.exec(s, ...a).toArray();
    this.q(`CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)`);
    this.q(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT, username TEXT, first INTEGER, last INTEGER, bad INTEGER DEFAULT 0, badat INTEGER DEFAULT 0)`);
    this.q(`CREATE TABLE IF NOT EXISTS access(uid INTEGER, course TEXT, status TEXT, code TEXT, at INTEGER, PRIMARY KEY(uid, course))`);
    this.q(`CREATE TABLE IF NOT EXISTS keys(code TEXT PRIMARY KEY, courses TEXT, max INTEGER, used INTEGER DEFAULT 0, note TEXT, at INTEGER)`);
    this.q(`CREATE TABLE IF NOT EXISTS lessons(course TEXT PRIMARY KEY, body TEXT, at INTEGER)`);
  }
  meta(k, v) { if (v !== undefined) this.q(`INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, k, String(v)); return this.q(`SELECT v FROM meta WHERE k=?`, k)[0]?.v ?? null; }
  owner() { return Number(this.env.ADMIN_ID || this.meta("owner") || 0); }
  touch(u) {
    const now = Date.now(), name = [u.first_name, u.last_name].filter(Boolean).join(" ").slice(0, 80), un = String(u.username || "").slice(0, 40);
    if (!this.owner() && un && un.toLowerCase() === String(this.env.ADMIN_USERNAME || "").toLowerCase()) this.meta("owner", u.id);
    const old = this.q(`SELECT last,name,username FROM users WHERE id=?`, u.id)[0];
    if (!old) this.q(`INSERT INTO users(id,name,username,first,last) VALUES(?,?,?,?,?)`, u.id, name, un, now, now);
    else if (now - old.last > 300000 || old.name !== name || old.username !== un) this.q(`UPDATE users SET name=?,username=?,last=? WHERE id=?`, name, un, now, u.id);
    const access = {}; for (const r of this.q(`SELECT course,status FROM access WHERE uid=?`, u.id)) access[r.course] = r.status;
    return { owner: this.owner() === u.id, access };
  }
  status(uid, course) { return this.owner() === uid ? "active" : this.q(`SELECT status FROM access WHERE uid=? AND course=?`, uid, course)[0]?.status ?? null; }
  redeem(uid, raw) {
    const code = String(raw || "").trim().toUpperCase().slice(0, 60), now = Date.now();
    const u = this.q(`SELECT bad,badat FROM users WHERE id=?`, uid)[0] || { bad: 0, badat: 0 };
    const bad = now - u.badat > 3600000 ? 0 : u.bad;
    if (bad >= 8) return { error: "Juda ko'p urinish. Bir soatdan keyin qayta urining." };
    if (this.q(`SELECT 1 FROM access WHERE uid=? AND status='blocked'`, uid).length) return { error: "Kirishingiz yopilgan. Admin bilan bog'laning." };
    const k = this.q(`SELECT * FROM keys WHERE code=?`, code)[0];
    if (!k) { this.q(`UPDATE users SET bad=?,badat=? WHERE id=?`, bad + 1, now, uid); return { error: "Kalit noto'g'ri. Qayta tekshiring yoki admin bilan bog'laning." }; }
    const fresh = k.courses.split(",").filter(c => !this.status(uid, c));
    if (!fresh.length) return { error: "Bu kalit bo'yicha so'rovingiz allaqachon bor." };
    if (k.max && k.used >= k.max) return { error: "Bu kalit ishlatib bo'lingan." };
    for (const c of fresh) this.q(`INSERT INTO access VALUES(?,?,'pending',?,?)`, uid, c, code, now);
    this.q(`UPDATE keys SET used=used+1 WHERE code=?`, code);
    return { ok: true, courses: fresh, code, note: k.note };
  }
  decide(uid, ok) {
    const rows = this.q(`SELECT course,code FROM access WHERE uid=? AND status='pending'`, uid);
    if (!rows.length) return { courses: [] };
    if (ok) this.q(`UPDATE access SET status='active',at=? WHERE uid=? AND status='pending'`, Date.now(), uid);
    else {
      this.q(`DELETE FROM access WHERE uid=? AND status='pending'`, uid);
      for (const c of new Set(rows.map(r => r.code))) this.q(`UPDATE keys SET used=MAX(0,used-1) WHERE code=?`, c);
    }
    return { courses: rows.map(r => r.course) };
  }
  kick(uid) { if (uid === this.owner()) return { n: 0 }; const n = this.q(`SELECT 1 FROM access WHERE uid=? AND status<>'blocked'`, uid).length; this.q(`UPDATE access SET status='blocked',at=? WHERE uid=?`, Date.now(), uid); return { n }; }
  restore(uid) { const r = this.q(`SELECT course FROM access WHERE uid=? AND status='blocked'`, uid); this.q(`UPDATE access SET status='active',at=? WHERE uid=? AND status='blocked'`, Date.now(), uid); return { courses: r.map(x => x.course) }; }
  panel() {
    const users = this.q(`SELECT id,name,username,first,last FROM users ORDER BY last DESC LIMIT 2000`), m = new Map(users.map(u => [u.id, Object.assign(u, { access: [] })]));
    for (const a of this.q(`SELECT * FROM access`)) m.get(a.uid)?.access.push({ course: a.course, status: a.status, code: a.code, at: a.at });
    const lessons = {}; for (const r of this.q(`SELECT course,at FROM lessons`)) lessons[r.course] = r.at;
    return { users, keys: this.q(`SELECT * FROM keys ORDER BY at DESC`), lessons, owner: this.owner() };
  }
  user(uid) { return this.q(`SELECT id,name,username FROM users WHERE id=?`, uid)[0] || null; }
  keyadd({ courses, max, note, code }) {
    const cs = (Array.isArray(courses) ? courses : []).filter(c => COURSES[c]);
    if (!cs.length) return { error: "Kamida bitta kurs tanlang." };
    let c = String(code || "").trim().toUpperCase();
    if (c && !/^[A-Z0-9-]{6,40}$/.test(c)) return { error: "Kalit 6-40 ta harf, raqam yoki chiziqchadan iborat bo'lsin." };
    if (!c) { const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", b = crypto.getRandomValues(new Uint8Array(12)); c = "MP-" + [...b].map((x, i) => (i && i % 4 === 0 ? "-" : "") + A[x % 32]).join(""); }
    if (this.q(`SELECT 1 FROM keys WHERE code=?`, c).length) return { error: "Bunday kalit bor." };
    this.q(`INSERT INTO keys VALUES(?,?,?,0,?,?)`, c, cs.join(","), Math.max(0, Math.min(10000, Number(max) || 0)), String(note || "").slice(0, 80), Date.now());
    return { ok: true, code: c };
  }
  keydel(code) { this.q(`DELETE FROM keys WHERE code=?`, String(code)); return { ok: true }; }
  putLessons(c, body) { this.q(`INSERT INTO lessons VALUES(?,?,?) ON CONFLICT(course) DO UPDATE SET body=excluded.body,at=excluded.at`, c, body, Date.now()); return { ok: true }; }
  getLessons(c) { return this.q(`SELECT body FROM lessons WHERE course=?`, c)[0]?.body ?? null; }
}

// Botni shu manzilga ulaydi: webhook va menyu tugmasi
async function connect(env, db, origin, force) {
  if (!force && (await db.meta("origin"))) return { ok: true };
  const secret = hex(await hmac(env.BOT_TOKEN, "webhook"));
  const a = await tg(env, "setWebhook", { url: origin + "/tg", secret_token: secret, allowed_updates: ["message", "callback_query"] });
  const b = await tg(env, "setChatMenuButton", { menu_button: { type: "web_app", text: "Darslik", web_app: { url: origin + "/" } } });
  if (a.ok && b.ok) await db.meta("origin", origin);
  return { ok: !!(a.ok && b.ok), error: a.ok ? b.description : a.description };
}
async function decide(env, db, origin, uid, ok) {
  const r = await db.decide(uid, ok);
  if (r.courses.length) await tg(env, "sendMessage", ok
    ? { chat_id: uid, text: `✅ Ruxsat berildi: ${list(r.courses)}. Darslikni ochishingiz mumkin.`, reply_markup: openBtn(origin + "/") }
    : { chat_id: uid, text: "❌ So'rovingiz rad etildi. Savol bo'lsa, admin bilan bog'laning." });
  return r;
}
async function webhook(req, env, db, origin) {
  if (!same(req.headers.get("x-telegram-bot-api-secret-token") || "", hex(await hmac(env.BOT_TOKEN, "webhook")))) return new Response("no", { status: 403 });
  const up = await req.json(), m = up.message, q = up.callback_query;
  if (m && m.chat?.type === "private" && m.from) {
    const me = await db.touch(m.from);
    if (/^\/(start|help)/.test(m.text || "")) await tg(env, "sendMessage", { chat_id: m.chat.id, text: me.owner ? "Salom, admin! Darslik ichida «Boshqaruv» tugmasi bor: so'rovlar, foydalanuvchilar va kalitlar o'sha yerda." : "Assalomu alaykum! Marketpluse darsligiga xush kelibsiz.\n\nDarslikni oching va kirish kalitini yozing. Admin tasdiqlagach, darslar ochiladi.", reply_markup: openBtn(origin + "/") });
  }
  if (q) {
    const x = /^(ok|no):(\d+)$/.exec(q.data || ""), me = await db.touch(q.from);
    if (!me.owner || !x) await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Faqat admin uchun" });
    else {
      const r = await decide(env, db, origin, Number(x[2]), x[1] === "ok");
      const t = !r.courses.length ? "Bu so'rov ko'rib bo'lingan" : x[1] === "ok" ? "✅ Ruxsat berildi" : "❌ Rad etildi";
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: t });
      if (q.message) await tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: (q.message.text || "") + "\n\n" + t });
    }
  }
  return json({ ok: true });
}
async function video(req, env, db, url) {
  const f = url.pathname.slice(7), [uid, exp, sig] = (url.searchParams.get("t") || "").split(".");
  const c = f.slice(0, 2);
  if (!/^[a-z0-9-]+\.mp4$/.test(f) || !COURSES[c] || Number(exp) < Date.now() || !same(sig || "", hex(await hmac(env.BOT_TOKEN, `video|${f}|${uid}|${exp}`)))) return new Response("Ruxsat yo'q", { status: 403 });
  if ((await db.status(Number(uid), c)) !== "active") return new Response("Ruxsat yo'q", { status: 403 });
  const a = await env.ASSETS.fetch(new Request(url.origin + url.pathname));
  if (!a.ok) return new Response("Topilmadi", { status: 404 });
  const h = { "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": "private, no-store" };
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  if (!r || (!r[1] && !r[2])) return new Response(a.body, { headers: h });
  const buf = await a.arrayBuffer(), n = buf.byteLength; // iPhone video uchun qismlab berish shart
  const s = r[1] ? Number(r[1]) : Math.max(0, n - Number(r[2])), e = r[1] && r[2] ? Math.min(Number(r[2]), n - 1) : n - 1;
  if (s > e) return new Response(null, { status: 416, headers: { "content-range": `bytes */${n}` } });
  return new Response(buf.slice(s, e + 1), { status: 206, headers: { ...h, "content-range": `bytes ${s}-${e}/${n}` } });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), p = url.pathname, db = env.BAZA.get(env.BAZA.idFromName("asosiy"));
    if (!env.BOT_TOKEN) return new Response("BOT_TOKEN hali kiritilmagan", { status: 503 });
    if (p === "/" || p === "/index.html") { ctx.waitUntil(connect(env, db, url.origin, false)); const r = await env.ASSETS.fetch(new Request(url.origin + "/")); return new Response(r.body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } }); }
    if (p === "/tg" && req.method === "POST") return webhook(req, env, db, url.origin);
    if (p.startsWith("/video/")) return video(req, env, db, url);
    if (!p.startsWith("/api/") || req.method !== "POST") return new Response("Topilmadi", { status: 404 });

    const u = await whoami(req.headers.get("x-init"), env);
    if (!u) return json({ error: "auth" }, 401);
    const me = await db.touch(u); let b = {}; try { b = await req.json(); } catch {}
    if (p === "/api/me") return json(me);
    if (p === "/api/key") {
      const r = await db.redeem(u.id, b.code); if (r.error) return json(r, 400);
      const own = await db.owner();
      if (own) await tg(env, "sendMessage", { chat_id: own, parse_mode: "HTML", text: `🔔 Yangi so'rov\n\n👤 ${esc([u.first_name, u.last_name].filter(Boolean).join(" "))}${u.username ? " (@" + esc(u.username) + ")" : ""}\n🆔 ${u.id}\n📚 ${list(r.courses)}\n🔑 ${esc(r.code)}${r.note ? " · " + esc(r.note) : ""}`, reply_markup: { inline_keyboard: [[{ text: "✅ Ruxsat berish", callback_data: "ok:" + u.id }, { text: "❌ Rad etish", callback_data: "no:" + u.id }]] } });
      return json({ ok: true });
    }
    if (p === "/api/lessons") {
      if (!COURSES[b.c] || (await db.status(u.id, b.c)) !== "active") return json({ error: "Ruxsat yo'q" }, 403);
      return json({ lessons: JSON.parse((await db.getLessons(b.c)) || "null") });
    }
    if (p === "/api/video") {
      const f = String(b.src || "").replace(/^video\//, "");
      if (!/^[a-z0-9-]+\.mp4$/.test(f) || (await db.status(u.id, f.slice(0, 2))) !== "active") return json({ error: "Ruxsat yo'q" }, 403);
      const exp = Date.now() + 3 * 3600000;
      return json({ url: `/video/${f}?t=${u.id}.${exp}.${hex(await hmac(env.BOT_TOKEN, `video|${f}|${u.id}|${exp}`))}` });
    }
    if (!me.owner) return json({ error: "Faqat admin uchun" }, 403);
    const id = Number(b.id);
    switch (p) {
      case "/api/admin/panel": return json(await db.panel());
      case "/api/admin/decide": return json(await decide(env, db, url.origin, id, !!b.ok));
      case "/api/admin/kick": { const r = await db.kick(id); if (r.n) await tg(env, "sendMessage", { chat_id: id, text: "⛔ Darslikka kirishingiz yopildi. Savol bo'lsa, admin bilan bog'laning." }); return json(r); }
      case "/api/admin/restore": { const r = await db.restore(id); if (r.courses.length) await tg(env, "sendMessage", { chat_id: id, text: "✅ Darslikka kirishingiz qayta ochildi.", reply_markup: openBtn(url.origin + "/") }); return json(r); }
      case "/api/admin/keyadd": { const r = await db.keyadd(b); return json(r, r.error ? 400 : 200); }
      case "/api/admin/keydel": return json(await db.keydel(b.code));
      case "/api/admin/connect": return json(await connect(env, db, url.origin, true));
      case "/api/admin/legacy": { const r = await env.ASSETS.fetch(new Request(url.origin + "/legacy.json")); return new Response(r.body, { headers: { "content-type": "application/json", "cache-control": "no-store" } }); }
      case "/api/admin/import": if (!COURSES[b.c] || !Array.isArray(b.lessons) || b.lessons.length > 50 || !b.lessons.every(l => l && typeof l.t === "string" && typeof l.html === "string")) return json({ error: "Dars formati noto'g'ri" }, 400); return json(await db.putLessons(b.c, JSON.stringify(b.lessons)));
    }
    return json({ error: "Topilmadi" }, 404);
  }
};
