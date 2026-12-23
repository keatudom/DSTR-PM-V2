// ============================================================
// site.ts — หน้างาน SE ชั้น 1 (2026-12-23 · โครงการแรกที่เปิดใช้)
//
// 5 งานที่ SE ทำทุกวัน: งานวันนี้ · ติ๊กเสร็จพร้อมรูป · ขอของ · รับของ · แจ้งปัญหา
// + เช็กลิสต์ก่อนเลิกงานตามกฎนิติ (รายการมาจาก projects.settings.site_rules.checks)
//
// กติกา:
//   - ทุกคำสั่งต้องส่ง project_id มาเอง (ไม่เดาเป็น bow-house เหมือน pidOf เดิม)
//   - ทุกคำสั่งอยู่ใน TOKEN_REQUIRED (ต้องล็อกอิน Google) — ดู lib/authz.ts
//   - ไม่ส่งตัวเลขต้นทุนออกไปหน้า SE (ใบขอซื้อไม่แนบ est_cost)
// ============================================================
import type { Env } from '../lib/env.ts';
import type { TokenPayload } from '../lib/auth.ts';
import { queryAll, queryFirst, exec } from '../lib/db.ts';
import { nextId } from '../lib/ids.ts';
import { putMedia } from '../lib/r2.ts';
import { todayStr, nowStr } from '../lib/time.ts';
import { autoLog } from '../lib/activity.ts';

type P = Record<string, unknown>;
type Row = Record<string, unknown>;

// ── ตัวช่วยบริสุทธิ์ (ทดสอบได้โดยไม่แตะฐานข้อมูล) ───────────────

export function requirePid(p: P): string {
  const pid = String(p.project_id ?? '').trim();
  if (!pid) throw new Error('ต้องระบุโครงการ (project_id)');
  return pid;
}

export interface SiteCheck { key: string; label: string; photo: boolean }
export interface SiteRules { days: string; hours: string; notes: string[]; checks: SiteCheck[] }

export function parseSettings(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw)) as Record<string, unknown>; } catch { return {}; }
}

export function siteRulesOf(settings: Record<string, unknown>): SiteRules {
  const r = (settings.site_rules || {}) as Record<string, unknown>;
  const checks = Array.isArray(r.checks) ? (r.checks as Record<string, unknown>[]) : [];
  return {
    days: String(r.days || ''),
    hours: String(r.hours || ''),
    notes: Array.isArray(r.notes) ? (r.notes as unknown[]).map(String) : [],
    checks: checks
      .filter((c) => c && c.key)
      .map((c) => ({ key: String(c.key), label: String(c.label || c.key), photo: !!c.photo })),
  };
}

export interface TaskLite {
  id: string; status: string; start_date: string; end_date: string; kind?: string;
  preds?: string; plan_key?: string;
}

const isDone = (t: { status?: unknown }) => String(t.status) === 'Done';

// งานวันนี้ = ยังไม่เสร็จ และช่วงเริ่ม–เสร็จคลุมวันนี้ · งานเลยกำหนด = ยังไม่เสร็จ และวันเสร็จผ่านไปแล้ว
// หมุด (ms) ไม่ใช่งานที่ SE ลงมือ → ไม่แสดง
export function splitToday<T extends TaskLite>(tasks: T[], today: string): { today: T[]; late: T[] } {
  const live = tasks.filter((t) => !isDone(t) && t.kind !== 'ms');
  return {
    today: live.filter((t) => t.start_date <= today && today <= t.end_date),
    late: live.filter((t) => t.end_date && t.end_date < today),
  };
}

// งานก่อนหน้าที่ยังไม่เสร็จ (ใช้เตือน SE ว่ายังเริ่มไม่ได้จริง)
export function openPreds<T extends TaskLite>(task: T, all: T[]): string[] {
  let keys: string[] = [];
  try { keys = JSON.parse(String(task.preds || '[]')); } catch { keys = []; }
  if (!Array.isArray(keys)) return [];
  const byKey = new Map(all.map((t) => [String(t.plan_key || ''), t]));
  return keys.filter((k) => {
    const t = byKey.get(String(k));
    return t ? !isDone(t) : false;
  });
}

export function assertTickAllowed(task: { photo_required?: unknown }, hasPhoto: boolean): void {
  if (String(task.photo_required) === 'TRUE' && !hasPhoto) {
    throw new Error('งานหน้างานต้องแนบรูปก่อนติ๊กเสร็จ');
  }
}

export function isDate(s: unknown): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}

function addDays(d: string, n: number): string {
  const t = new Date(d + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

// ── ตัวช่วยฐานข้อมูล ────────────────────────────────────────

function actorOf(p: P): TokenPayload | null { return (p.__actor as TokenPayload | null) ?? null; }
function actorName(p: P): string {
  const a = actorOf(p);
  return a ? String(a.name || a.email || a.sid || '') : '';
}

async function projectRow(env: Env, pid: string): Promise<Row> {
  const row = await queryFirst<Row>(env, 'SELECT project_id, name, settings, end_date FROM projects WHERE project_id = ?', pid);
  if (!row) throw new Error('ไม่พบโครงการ ' + pid);
  return row;
}

async function taskOf(env: Env, pid: string, taskId: unknown): Promise<Row> {
  const t = await queryFirst<Row>(env, 'SELECT * FROM tasks WHERE id = ? AND project_id = ?', String(taskId || ''), pid);
  if (!t) throw new Error('ไม่พบงานนี้ในโครงการ');
  return t;
}

async function savePhoto(env: Env, pid: string, subtype: string, name: string, dataUrl: unknown): Promise<{ key: string; url: string } | null> {
  if (!dataUrl) return null;
  const s = String(dataUrl);
  if (!/^data:image\//.test(s)) throw new Error('รองรับเฉพาะไฟล์รูป');
  return putMedia(env, pid, subtype, name, s);
}

const TASK_COLS = 'id, ff_code, zone, name, status, start_date, end_date, done_date, person_in_charge, plan_key, preds, team, kind, photo_required';

// ── คำสั่ง ──────────────────────────────────────────────────

// หน้า SE เรียกครั้งเดียวได้ครบทุกกล่อง
export async function siteBundle(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const today = isDate(p.date) ? String(p.date) : todayStr();
  const proj = await projectRow(env, pid);
  const settings = parseSettings(proj.settings);
  const rules = siteRulesOf(settings);

  const tasks = await queryAll<TaskLite & Row>(env, `SELECT ${TASK_COLS} FROM tasks WHERE project_id = ? ORDER BY start_date, id`, pid);
  const codes = await queryAll<Row>(env, 'SELECT task_id, ff_code FROM task_codes WHERE project_id = ?', pid);
  const codesBy: Record<string, string[]> = {};
  for (const c of codes) (codesBy[String(c.task_id)] ||= []).push(String(c.ff_code));
  const photoCounts = await queryAll<Row>(env, 'SELECT task_id, COUNT(*) AS n FROM task_photos WHERE project_id = ? GROUP BY task_id', pid);
  const photosBy: Record<string, number> = {};
  for (const r of photoCounts) photosBy[String(r.task_id)] = Number(r.n);

  const nameByKey: Record<string, string> = {};
  for (const t of tasks) nameByKey[String(t.plan_key || '')] = String(t.name || '');
  const decorate = (t: TaskLite & Row) => ({
    ...t,
    codes: codesBy[String(t.id)] || [],
    photos: photosBy[String(t.id)] || 0,
    // ชื่องานด้วย ไม่ใช่แค่รหัส — SE ไม่ได้จำรหัสแผน (เช่น M_SIGN = ลงนามสัญญา)
    waiting_for: openPreds(t, tasks).map((k) => ({ key: k, name: nameByKey[k] || k })),
  });
  const { today: todays, late } = splitToday(tasks, today);
  const doneToday = tasks.filter((t) => isDone(t) && String(t.done_date || '') === today);

  // ของที่ต้องมาถึงภายใน 7 วัน (หรือเลยวันต้องใช้แล้ว) และยังไม่รับ — ไม่ส่งตัวเลขเงิน
  const horizon = addDays(today, 7);
  const prs = await queryAll<Row>(env,
    `SELECT pr_id, name, type_label, codes, qty, unit, need_date, need_task, status, source, requested_by, note
       FROM purchase_requests
      WHERE project_id = ? AND status NOT IN ('received','cancelled')
        AND (need_date <= ? OR source = 'site')
      ORDER BY need_date, pr_id`, pid, horizon);
  const issues = await queryAll<Row>(env,
    `SELECT issue_id, date, ff_code, task_id, text, photo_url, severity, status, created_by, created_at
       FROM site_issues WHERE project_id = ? AND status = 'open' ORDER BY severity DESC, created_at DESC`, pid);
  const checks = await queryAll<Row>(env,
    'SELECT check_key, done, photo_url, checked_by, checked_at FROM daily_checks WHERE project_id = ? AND date = ?', pid, today);

  return {
    project: { id: pid, name: proj.name, hand_date: settings.hand_date || proj.end_date || '' },
    today,
    rules,
    tasks_today: todays.map(decorate),
    tasks_late: late.map(decorate),
    tasks_done_today: doneToday.map(decorate),
    progress: { done: tasks.filter(isDone).length, total: tasks.filter((t) => t.kind !== 'ms').length },
    purchase: prs.map((r) => ({ ...r, overdue: String(r.need_date || '') !== '' && String(r.need_date) < today })),
    issues,
    checks,
  };
}

// รายการงานทั้งหมด (สำหรับเลือกงานตอนแจ้งปัญหา/ขอของ)
export async function siteTasks(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  return queryAll(env, `SELECT ${TASK_COLS} FROM tasks WHERE project_id = ? ORDER BY start_date, id`, pid);
}

export async function siteTickTask(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const task = await taskOf(env, pid, p.task_id);
  const undo = p.undo === true || p.undo === 'true';
  if (undo) {
    await exec(env, "UPDATE tasks SET status = 'Not Started', done_date = '' WHERE id = ?", task.id);
    await autoLog(env, '↩️ ยกเลิกเสร็จ: ' + task.name, { meta: { task_id: task.id, event: 'task_undo' }, actor: actorOf(p), project_id: pid });
    return { ok: true, task_id: task.id, status: 'Not Started' };
  }
  const existing = await queryFirst<Row>(env, 'SELECT COUNT(*) AS n FROM task_photos WHERE task_id = ?', task.id);
  const hasOld = Number(existing?.n || 0) > 0;
  assertTickAllowed(task, !!p.photo || hasOld);
  const media = await savePhoto(env, pid, 'tasks', String(task.id) + '.jpg', p.photo);
  if (media) {
    const photoId = await nextId(env, 'TP', 4);
    await exec(env,
      `INSERT INTO task_photos (photo_id, project_id, task_id, report_id, url, drive_id, r2_key, caption, client_visible, uploaded_at, uploaded_by)
       VALUES (?, ?, ?, '', ?, '', ?, ?, 'FALSE', ?, ?)`,
      photoId, pid, task.id, media.url, media.key, String(p.note || ''), nowStr(), actorName(p));
  }
  const day = isDate(p.done_date) ? String(p.done_date) : todayStr();
  await exec(env, "UPDATE tasks SET status = 'Done', done_date = ?, notes = CASE WHEN ? = '' THEN notes ELSE ? END WHERE id = ?",
    day, String(p.note || ''), String(p.note || ''), task.id);
  try {
    await autoLog(env, '✓ เสร็จ: ' + task.name + (task.ff_code ? ' (' + task.ff_code + ')' : ''), {
      tags_ff: task.ff_code ? [String(task.ff_code)] : [], meta: { task_id: task.id, event: 'task_done' },
      actor: actorOf(p), project_id: pid,
    });
  } catch { /* บันทึกกิจกรรมเป็นของแถม ห้ามทำให้ติ๊กไม่สำเร็จ */ }
  return { ok: true, task_id: task.id, status: 'Done', done_date: day, photo_url: media?.url || '' };
}

// ขอของ: เลือกรายการในแผน (pr_id) หรือพิมพ์ของใหม่ (name)
export async function createPr(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const who = actorName(p);
  const at = nowStr();
  if (p.pr_id) {
    const pr = await queryFirst<Row>(env, 'SELECT pr_id, status FROM purchase_requests WHERE pr_id = ? AND project_id = ?', String(p.pr_id), pid);
    if (!pr) throw new Error('ไม่พบรายการนี้ในแผนจัดซื้อ');
    if (['received', 'cancelled'].indexOf(String(pr.status)) >= 0) throw new Error('รายการนี้รับของแล้วหรือยกเลิกแล้ว');
    await exec(env,
      `UPDATE purchase_requests SET status = CASE WHEN status = 'planned' THEN 'requested' ELSE status END,
         requested_by = ?, requested_at = ?, need_date = CASE WHEN ? = '' THEN need_date ELSE ? END,
         note = CASE WHEN ? = '' THEN note ELSE ? END
       WHERE pr_id = ?`,
      who, at, isDate(p.need_date) ? String(p.need_date) : '', isDate(p.need_date) ? String(p.need_date) : '',
      String(p.note || ''), String(p.note || ''), pr.pr_id);
    return { ok: true, pr_id: pr.pr_id };
  }
  const name = String(p.name || '').trim();
  if (!name) throw new Error('ต้องระบุชื่อของที่ขอ');
  if (!isDate(p.need_date)) throw new Error('ต้องระบุวันที่ต้องใช้ของ');
  const prId = await nextId(env, 'PRQ', 4);
  const codes = Array.isArray(p.codes) ? p.codes.map(String) : p.codes ? [String(p.codes)] : [];
  await exec(env,
    `INSERT INTO purchase_requests (pr_id, project_id, name, codes, qty, unit, need_date, need_task, status, source, requested_by, requested_at, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'requested', 'site', ?, ?, ?, ?)`,
    prId, pid, name, JSON.stringify(codes), p.qty === undefined || p.qty === '' ? null : Number(p.qty), String(p.unit || ''),
    String(p.need_date), String(p.need_task || ''), who, at, String(p.note || ''), at);
  return { ok: true, pr_id: prId };
}

export async function receivePr(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const pr = await queryFirst<Row>(env, 'SELECT pr_id, po_id, qty, status FROM purchase_requests WHERE pr_id = ? AND project_id = ?', String(p.pr_id || ''), pid);
  if (!pr) throw new Error('ไม่พบรายการนี้');
  if (String(pr.status) === 'cancelled') throw new Error('รายการนี้ยกเลิกแล้ว');
  const media = await savePhoto(env, pid, 'receipts', String(pr.pr_id) + '.jpg', p.photo);
  const rid = await nextId(env, 'RC', 4);
  const qty = p.qty === undefined || p.qty === '' ? pr.qty : Number(p.qty);
  await exec(env,
    `INSERT INTO receipts (receipt_id, project_id, pr_id, po_id, received_date, qty, photo_url, r2_key, received_by, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rid, pid, pr.pr_id, pr.po_id || '', isDate(p.date) ? String(p.date) : todayStr(), qty ?? null,
    media?.url || '', media?.key || '', actorName(p), String(p.note || ''), nowStr());
  const partial = p.partial === true || p.partial === 'true';
  if (!partial) await exec(env, "UPDATE purchase_requests SET status = 'received' WHERE pr_id = ?", pr.pr_id);
  return { ok: true, receipt_id: rid, pr_id: pr.pr_id, status: partial ? pr.status : 'received' };
}

export async function createIssue(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const text = String(p.text || '').trim();
  if (!text) throw new Error('ต้องพิมพ์รายละเอียดปัญหา');
  const media = await savePhoto(env, pid, 'issues', 'issue.jpg', p.photo);
  const id = await nextId(env, 'ISS', 4);
  await exec(env,
    `INSERT INTO site_issues (issue_id, project_id, date, ff_code, task_id, text, photo_url, r2_key, severity, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    id, pid, todayStr(), String(p.ff_code || ''), String(p.task_id || ''), text, media?.url || '', media?.key || '',
    p.severity === 'urgent' ? 'urgent' : 'normal', actorName(p), nowStr());
  return { ok: true, issue_id: id };
}

export async function closeIssue(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const row = await queryFirst<Row>(env, 'SELECT issue_id FROM site_issues WHERE issue_id = ? AND project_id = ?', String(p.issue_id || ''), pid);
  if (!row) throw new Error('ไม่พบปัญหานี้');
  await exec(env, "UPDATE site_issues SET status = 'closed', closed_by = ?, closed_at = ?, close_note = ? WHERE issue_id = ?",
    actorName(p), nowStr(), String(p.note || ''), row.issue_id);
  return { ok: true, issue_id: row.issue_id, status: 'closed' };
}

export async function listIssues(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const status = p.status === 'closed' || p.status === 'all' ? String(p.status) : 'open';
  return queryAll(env,
    `SELECT issue_id, date, ff_code, task_id, text, photo_url, severity, status, created_by, created_at, closed_by, closed_at, close_note
       FROM site_issues WHERE project_id = ? ${status === 'all' ? '' : 'AND status = ?'} ORDER BY created_at DESC`,
    ...(status === 'all' ? [pid] : [pid, status]));
}

export async function setDailyCheck(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const proj = await projectRow(env, pid);
  const rules = siteRulesOf(parseSettings(proj.settings));
  const key = String(p.check_key || '');
  const def = rules.checks.find((c) => c.key === key);
  if (!def) throw new Error('ไม่มีรายการเช็กนี้ในกฎของโครงการ');
  const day = isDate(p.date) ? String(p.date) : todayStr();
  const done = !(p.done === false || p.done === 'false');
  const old = await queryFirst<Row>(env, 'SELECT photo_url, r2_key FROM daily_checks WHERE project_id = ? AND date = ? AND check_key = ?', pid, day, key);
  const media = await savePhoto(env, pid, 'checks', day + '_' + key + '.jpg', p.photo);
  if (done && def.photo && !media && !(old && old.photo_url)) throw new Error('รายการนี้ต้องแนบรูป');
  await exec(env,
    `INSERT INTO daily_checks (project_id, date, check_key, done, photo_url, r2_key, checked_by, checked_at, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, date, check_key) DO UPDATE SET done = excluded.done,
       photo_url = CASE WHEN excluded.photo_url = '' THEN daily_checks.photo_url ELSE excluded.photo_url END,
       r2_key = CASE WHEN excluded.r2_key = '' THEN daily_checks.r2_key ELSE excluded.r2_key END,
       checked_by = excluded.checked_by, checked_at = excluded.checked_at, note = excluded.note`,
    pid, day, key, done ? 'TRUE' : 'FALSE', media?.url || '', media?.key || '', actorName(p), nowStr(), String(p.note || ''));
  return { ok: true, date: day, check_key: key, done };
}
