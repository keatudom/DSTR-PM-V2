// ============================================================
// modules/client_portal.ts — ประตูเจ้าบ้าน + หน้าเจ้าบ้าน (2026-12-22)
// ดู docs/client-portal/DECISIONS.md
//
// actions:
//   client_login          (เปิด)    — แลก "รหัสเข้าบ้าน" เป็นบัตรผ่านเจ้าบ้าน
//   client_get_home       (READ)    — ข้อมูลทั้งหน้าเจ้าบ้านในคำขอเดียว (ห้อง + % + รูปที่คัดแล้ว)
//   client_photo_add      (MANAGE)  — เอารูปจากคลังรูปของโครงการเข้าอัลบั้มเจ้าบ้าน
//   client_photo_update   (MANAGE)  — แก้คำบรรยาย / ย้ายห้อง
//   client_photo_remove   (MANAGE)  — นำรูปออกจากอัลบั้มเจ้าบ้าน
//   client_access_get     (MANAGE)  — สถานะรหัสเข้าบ้านของโครงการ
//   client_access_create  (MANAGE)  — สร้างรหัสใหม่ (รหัสเก่าใช้ไม่ได้ทันที)
//   client_access_revoke  (MANAGE)  — ปิดการเข้าถึงของเจ้าบ้าน
//
// ⛔⛔ กติกาไฟล์นี้ (หน้านี้คือสิ่งที่ "คนนอกบริษัท" เห็น):
//   1) ห้ามอ่านตารางเงิน (contracts / milestones / payments / ราคา) — เจ้าบ้านไม่เห็นเงินเลย (มติ 2026-07-18)
//   2) ทุกคิวรีต้องกรองโครงการ
//   3) คืนค่าแบบเลือกช่องทีละช่อง (whitelist) — ห้าม spread แถวดิบจากฐานข้อมูล
//      ช่องที่ห้ามหลุดถึงเจ้าบ้าน: รหัส F-xx · ราคา/น้ำหนักงาน · ชื่อคนอัป · หมายเหตุภายใน · id คลังรูป
// ============================================================
import type { Env } from '../lib/env.ts';
import type { TokenPayload } from '../lib/auth.ts';
import { issueToken } from '../lib/auth.ts';
import { roleHasCap } from '../lib/authz.ts';
import { queryAll, queryFirst, exec, pidOf, projectScope, fmtDate } from '../lib/db.ts';
import { nowStr } from '../lib/time.ts';
import { getGallery } from './gallery.ts';
import {
  generateCode, normalizeCode, formatCode, hashCode, clientSid, CODE_LEN,
} from '../lib/client_access.ts';

export const OTHER_ROOM = 'พื้นที่อื่นๆ';

// ── ตรรกะคิด % รายห้อง (ฟังก์ชันล้วน — ทดสอบได้โดยไม่ต้องมีฐานข้อมูล) ──────────
export interface FFIn { code: string; area?: unknown; zone?: unknown; price?: unknown }
export interface TaskIn { ff_code?: unknown; status?: unknown; weight?: unknown; done_date?: unknown }
export interface RoomCalc {
  name: string;
  zone: string;
  pct: number;          // 0-100 จำนวนเต็ม (ไม่ปัดขึ้นเป็น 100 จนกว่าจะเสร็จจริง)
  status: 'done' | 'in_progress' | 'not_started';
  pieces: number;       // จำนวนชิ้นงานในห้อง (ไม่บอกรหัส)
  last_update: string;  // วันที่งานล่าสุดในห้องเสร็จ 'YYYY-MM-DD'
  ff_codes: string[];   // ⚠️ ใช้ฝั่งทีมงานเท่านั้น — client_get_home ตัดทิ้งก่อนส่งเจ้าบ้าน
}

function natKey(s: string): string {
  // 'Zone 10' หลัง 'Zone 2' · 'F-02B' หลัง 'F-02'
  return String(s || '').replace(/\d+/g, (d) => d.padStart(6, '0'));
}

// น้ำหนัก task: ค่าว่าง/0 = 1 (ตรงกับ state.js ฝั่งหน้าเว็บ: Number(t.weight) || 1)
const tw = (t: TaskIn) => Number(t.weight) || 1;

// สูตรเดียวกับแดชบอร์ด (state.js calcFFProgressWeighted + getProjectsProgress):
//   % ชิ้นงาน = น้ำหนักงานย่อยที่เสร็จ ÷ น้ำหนักงานย่อยทั้งหมด
//   % ห้อง    = เฉลี่ย % ชิ้นงานในห้อง ถ่วงด้วยราคาชิ้นงาน (ยังไม่ใส่ราคา → ถ่วงเท่ากัน)
export function buildRooms(ffs: FFIn[], tasks: TaskIn[]): RoomCalc[] {
  const tasksBy: Record<string, TaskIn[]> = {};
  for (const t of tasks) (tasksBy[String(t.ff_code || '')] ||= []).push(t);

  const sorted = [...ffs].sort((a, b) => natKey(String(a.code)).localeCompare(natKey(String(b.code))));
  const groups = new Map<string, { zone: string; ffs: FFIn[] }>();
  for (const f of sorted) {
    const name = String(f.area ?? '').trim() || OTHER_ROOM;
    const g = groups.get(name) || { zone: String(f.zone ?? '').trim(), ffs: [] };
    if (!g.zone) g.zone = String(f.zone ?? '').trim();
    g.ffs.push(f);
    groups.set(name, g);
  }

  const rooms: RoomCalc[] = [];
  for (const [name, g] of groups) {
    const priceSum = g.ffs.reduce((s, f) => s + (Number(f.price) || 0), 0);
    let frac = 0;
    let last = '';
    for (const f of g.ffs) {
      const ts = tasksBy[String(f.code)] || [];
      const total = ts.reduce((s, t) => s + tw(t), 0);
      const done = ts.filter((t) => String(t.status || '') === 'Done').reduce((s, t) => s + tw(t), 0);
      const ffPct = total > 0 ? done / total : 0;
      const w = priceSum > 0 ? (Number(f.price) || 0) / priceSum : 1 / g.ffs.length;
      frac += w * ffPct;
      for (const t of ts) {
        if (String(t.status || '') !== 'Done') continue;
        const d = fmtDate(t.done_date);
        if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d > last) last = d;
      }
    }
    const raw = frac * 100;
    // เสร็จจริง 100 เท่านั้นถึงขึ้น 100 · ทำไปนิดเดียวก็ไม่โชว์ 0 (เจ้าบ้านจะคิดว่ายังไม่เริ่ม)
    let pct = raw >= 99.999 ? 100 : Math.min(99, Math.round(raw));
    if (raw > 0 && pct === 0) pct = 1;
    rooms.push({
      name,
      zone: g.zone,
      pct,
      status: pct >= 100 ? 'done' : pct > 0 ? 'in_progress' : 'not_started',
      pieces: g.ffs.length,
      last_update: last,
      ff_codes: g.ffs.map((f) => String(f.code)),
    });
  }

  // เรียงตาม Zone (ไล่ชั้น/พื้นที่ของบ้าน) → "พื้นที่อื่นๆ" ไว้ท้ายสุด
  rooms.sort((a, b) => {
    if (a.name === OTHER_ROOM) return 1;
    if (b.name === OTHER_ROOM) return -1;
    return natKey(a.zone).localeCompare(natKey(b.zone));
  });
  return rooms;
}

// ชื่อที่ใช้ทักเจ้าบ้าน: settings.client_display_name → ชื่อเล่นในวงเล็บ "(คุณโบว์)" → ช่อง client
export function greetingName(client: unknown, settingsJson: unknown): string {
  try {
    const st = settingsJson ? JSON.parse(String(settingsJson)) : null;
    if (st && typeof st.client_display_name === 'string' && st.client_display_name.trim()) {
      return st.client_display_name.trim();
    }
  } catch { /* settings พัง → ใช้ทางอื่น */ }
  const c = String(client ?? '').trim();
  const m = c.match(/\(([^)]+)\)\s*$/);
  return m ? m[1].trim() : c;
}

function actorOf(p: Record<string, unknown>): TokenPayload | null {
  return (p.__actor as TokenPayload) || null;
}
function actorName(p: Record<string, unknown>): string {
  const a = actorOf(p);
  return a ? String(a.name || a.email || a.sid || '') : '';
}

// ── client_login ─────────────────────────────────────────────
export async function clientLogin(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const code = normalizeCode(p.code);
  const fail = 'รหัสเข้าบ้านไม่ถูกต้อง หรือถูกยกเลิกแล้ว — ตรวจสอบรหัสอีกครั้ง หรือขอรหัสใหม่จากทีมงาน';
  if (code.length !== CODE_LEN) throw new Error(fail);

  const hash = await hashCode(code, env.AUTH_SECRET);
  const row = await queryFirst<{ project_id: string; gen: number }>(
    env, 'SELECT project_id, gen FROM client_access WHERE code_hash = ? AND active = 1', hash,
  );
  if (!row) throw new Error(fail);

  const proj = await queryFirst<{ name: string; client: string; settings: string }>(
    env, 'SELECT name, client, settings FROM projects WHERE project_id = ?', row.project_id,
  );
  if (!proj) throw new Error(fail);

  const greet = greetingName(proj.client, proj.settings);
  const token = await issueToken(
    { staff_id: clientSid(row.project_id, Number(row.gen)), email: '', name: greet, auth_role: 'client' },
    env.AUTH_SECRET,
  );
  await exec(
    env,
    'UPDATE client_access SET last_login_at = ?, login_count = COALESCE(login_count, 0) + 1 WHERE project_id = ?',
    nowStr(), row.project_id,
  );
  return { token, project_id: row.project_id, project_name: String(proj.name || ''), greeting_name: greet };
}

// ── client_get_home ──────────────────────────────────────────
interface PhotoOut { id: string; url: string; caption: string; date: string }

export async function clientGetHome(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  const actor = actorOf(p);
  const isStaff = !!actor && actor.role !== 'client';

  const proj = await queryFirst<{ name: string; client: string; settings: string; status: string }>(
    env, 'SELECT name, client, settings, status FROM projects WHERE project_id = ?', pid,
  );
  if (!proj) throw new Error('ไม่พบโครงการนี้');

  const sc = projectScope(pid);
  const ffs = await queryAll<FFIn>(env, `SELECT code, area, zone, price FROM ff_items WHERE ${sc.sql}`, ...sc.binds);
  const tasks = await queryAll<TaskIn>(env, `SELECT ff_code, status, weight, done_date FROM tasks WHERE ${sc.sql}`, ...sc.binds);
  const rooms = buildRooms(ffs, tasks);

  // 1) อัลบั้มที่ทีมงานคัด
  const curated = await queryAll<{ id: string; room: string; url: string; caption: string; taken_date: string; source_id: string }>(
    env,
    `SELECT id, room, url, caption, taken_date, source_id FROM client_photos
      WHERE project_id = ? AND removed_at IS NULL
      ORDER BY sort ASC, taken_date DESC, added_at DESC`,
    pid,
  );

  // 2) รูปหลักฐานงานที่ถูกติ๊ก "ให้เจ้าบ้านเห็น" ไว้แต่เดิม (task_photos.client_visible) → เข้าห้องตามชิ้นงาน
  const roomOfFF: Record<string, string> = {};
  for (const r of rooms) for (const c of r.ff_codes) roomOfFF[c] = r.name;
  const tpScope = projectScope(pid, 'tp.project_id');
  const legacy = await queryAll<{ photo_id: string; url: string; caption: string; uploaded_at: string; ff_code: string }>(
    env,
    `SELECT tp.photo_id, tp.url, tp.caption, tp.uploaded_at, t.ff_code FROM task_photos tp
       LEFT JOIN tasks t ON t.id = tp.task_id
      WHERE ${tpScope.sql} AND tp.client_visible IN ('TRUE', 'true', '1')
        AND tp.url IS NOT NULL AND tp.url <> ''`,
    ...tpScope.binds,
  );

  const photosBy: Record<string, PhotoOut[]> = {};
  const push = (room: string, ph: PhotoOut) => { (photosBy[room] ||= []).push(ph); };
  for (const c of curated) {
    push(String(c.room), { id: String(c.id), url: String(c.url), caption: String(c.caption || ''), date: fmtDate(c.taken_date) });
  }
  for (const l of legacy) {
    const room = roomOfFF[String(l.ff_code || '')] || OTHER_ROOM;
    push(room, { id: 'tp:' + String(l.photo_id), url: String(l.url), caption: String(l.caption || ''), date: fmtDate(l.uploaded_at) });
  }

  // ห้องที่มีรูปแต่ไม่มีชิ้นงานแล้ว (เช่นเปลี่ยนชื่อพื้นที่) → ยังโชว์รูป แต่ไม่มี %
  const outRooms: Record<string, unknown>[] = rooms.map((r) => ({
    name: r.name, zone: r.zone, pct: r.pct, status: r.status, pieces: r.pieces,
    last_update: r.last_update, photos: photosBy[r.name] || [],
  }));
  for (const name of Object.keys(photosBy)) {
    if (rooms.some((r) => r.name === name)) continue;
    outRooms.push({ name, zone: '', pct: null, status: 'photos_only', pieces: 0, last_update: '', photos: photosBy[name] });
  }

  let updated = '';
  for (const r of rooms) if (r.last_update > updated) updated = r.last_update;
  for (const k of Object.keys(photosBy)) for (const ph of photosBy[k]) if (ph.date > updated) updated = ph.date;

  const out: Record<string, unknown> = {
    project: {
      name: String(proj.name || ''),
      greeting_name: greetingName(proj.client, proj.settings),
      updated_at: updated,
      closed: String(proj.status || '') === 'archived',
    },
    rooms: outRooms,
    viewer: isStaff ? 'staff' : 'client',
  };

  // ฝั่งทีมงานเท่านั้น: ข้อมูลไว้คัดรูป (รหัสชิ้นงานต่อห้อง + รูปไหนอยู่ในอัลบั้มแล้ว)
  if (isStaff && actor) {
    const ffByRoom: Record<string, string[]> = {};
    for (const r of rooms) ffByRoom[r.name] = r.ff_codes;
    out.staff = {
      can_manage: roleHasCap(actor.role, 'MANAGE'),
      ff_by_room: ffByRoom,
      sources: curated.map((c) => ({ id: String(c.id), room: String(c.room), source_id: String(c.source_id || '') })),
    };
  }
  return out;
}

// ── อัลบั้มเจ้าบ้าน (ทีมงาน) ─────────────────────────────────
async function projectRoomNames(env: Env, pid: string): Promise<Set<string>> {
  const sc = projectScope(pid);
  const ffs = await queryAll<FFIn>(env, `SELECT code, area, zone FROM ff_items WHERE ${sc.sql}`, ...sc.binds);
  const names = new Set<string>(buildRooms(ffs, []).map((r) => r.name));
  names.add(OTHER_ROOM);
  return names;
}

function newPhotoId(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return 'CP-' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function clientPhotoAdd(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  const room = String(p.room ?? '').trim();
  if (!room) throw new Error('ต้องระบุห้อง');
  if (!(await projectRoomNames(env, pid)).has(room)) throw new Error('ไม่พบห้องนี้ในโครงการ: ' + room);

  const ids = Array.isArray(p.source_ids) ? (p.source_ids as unknown[]).map(String).filter(Boolean) : [];
  if (!ids.length) throw new Error('ยังไม่ได้เลือกรูป');
  if (ids.length > 60) throw new Error('เลือกได้ครั้งละไม่เกิน 60 รูป');

  // ⚠️ url เอาจาก "คลังรูปของโครงการนี้" ที่เซิร์ฟเวอร์ดึงเอง — ไม่รับ url จากหน้าเว็บ
  //    → เอารูปของบ้านอื่น/ลิงก์แปลกปลอมมาใส่อัลบั้มเจ้าบ้านไม่ได้
  const gal = await getGallery(env, { project_id: pid, limit: 2000 });
  const byId: Record<string, { url: string; date: string }> = {};
  for (const it of gal.items) byId[it.id] = { url: it.url, date: it.date };

  const existing = await queryAll<{ source_id: string; sort: number }>(
    env, 'SELECT source_id, sort FROM client_photos WHERE project_id = ? AND room = ? AND removed_at IS NULL', pid, room,
  );
  const have = new Set(existing.map((e) => String(e.source_id || '')));
  let sort = existing.reduce((m, e) => Math.max(m, Number(e.sort) || 0), 0);

  let added = 0;
  const skipped: string[] = [];
  const by = actorName(p);
  const now = nowStr();
  for (const sid of ids) {
    const it = byId[sid];
    if (!it || have.has(sid)) { skipped.push(sid); continue; }
    sort += 1;
    await exec(
      env,
      `INSERT INTO client_photos (id, project_id, room, source_id, url, caption, taken_date, sort, added_by, added_at)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)`,
      newPhotoId(), pid, room, sid, it.url, it.date || '', sort, by, now,
    );
    have.add(sid);
    added += 1;
  }
  return { ok: true, added, skipped: skipped.length };
}

export async function clientPhotoUpdate(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  const id = String(p.id ?? '');
  if (!id) throw new Error('ต้องระบุรูป');
  const row = await queryFirst<{ id: string }>(
    env, 'SELECT id FROM client_photos WHERE id = ? AND project_id = ? AND removed_at IS NULL', id, pid,
  );
  if (!row) throw new Error('ไม่พบรูปนี้ในอัลบั้มเจ้าบ้าน');

  if (p.caption !== undefined) {
    const cap = String(p.caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    await exec(env, 'UPDATE client_photos SET caption = ? WHERE id = ? AND project_id = ?', cap, id, pid);
  }
  if (p.room !== undefined) {
    const room = String(p.room ?? '').trim();
    if (!(await projectRoomNames(env, pid)).has(room)) throw new Error('ไม่พบห้องนี้ในโครงการ: ' + room);
    await exec(env, 'UPDATE client_photos SET room = ? WHERE id = ? AND project_id = ?', room, id, pid);
  }
  return { ok: true };
}

export async function clientPhotoRemove(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  const id = String(p.id ?? '');
  if (!id) throw new Error('ต้องระบุรูป');
  const r = await exec(
    env, 'UPDATE client_photos SET removed_at = ? WHERE id = ? AND project_id = ? AND removed_at IS NULL', nowStr(), id, pid,
  );
  if (!r.meta || !r.meta.changes) throw new Error('ไม่พบรูปนี้ในอัลบั้มเจ้าบ้าน');
  return { ok: true };
}

// ── รหัสเข้าบ้าน (ทีมงาน) ─────────────────────────────────────
export async function clientAccessGet(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  const row = await queryFirst<Record<string, unknown>>(env, 'SELECT * FROM client_access WHERE project_id = ?', pid);
  if (!row) return { exists: false, active: false };
  return {
    exists: true,
    active: Number(row.active) === 1,
    code_hint: String(row.code_hint || ''),
    created_at: String(row.created_at || ''),
    created_by: String(row.created_by || ''),
    last_login_at: String(row.last_login_at || ''),
    login_count: Number(row.login_count || 0),
  };
}

export async function clientAccessCreate(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  const proj = await queryFirst<{ project_id: string }>(env, 'SELECT project_id FROM projects WHERE project_id = ?', pid);
  if (!proj) throw new Error('ไม่พบโครงการนี้');

  const code = generateCode();
  const hash = await hashCode(code, env.AUTH_SECRET);
  const cur = await queryFirst<{ gen: number }>(env, 'SELECT gen FROM client_access WHERE project_id = ?', pid);
  const gen = (cur ? Number(cur.gen) || 0 : 0) + 1;
  await exec(
    env,
    `INSERT INTO client_access (project_id, code_hash, code_hint, gen, active, created_at, created_by, last_login_at, login_count)
     VALUES (?, ?, ?, ?, 1, ?, ?, NULL, 0)
     ON CONFLICT(project_id) DO UPDATE SET
       code_hash = excluded.code_hash, code_hint = excluded.code_hint, gen = excluded.gen, active = 1,
       created_at = excluded.created_at, created_by = excluded.created_by, last_login_at = NULL, login_count = 0`,
    pid, hash, code.slice(-2), gen, nowStr(), actorName(p),
  );
  // ⚠️ รหัสจริงออกจากเซิร์ฟเวอร์ "ครั้งเดียว" ตรงนี้ — ไม่ได้เก็บไว้ที่ไหน
  return { ok: true, code: formatCode(code), raw_code: code, gen };
}

export async function clientAccessRevoke(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  await exec(env, 'UPDATE client_access SET active = 0, gen = gen + 1 WHERE project_id = ?', pid);
  return { ok: true };
}
