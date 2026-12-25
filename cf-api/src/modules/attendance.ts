// ============================================================
// attendance.ts — "วันเข้าหน้างาน แผน vs จริง" (2026-12-25)
//
// หลักของเจ้าของงาน (25 ธ.ค. 69): แพลตฟอร์มเน้น "บันทึกจริง"
//   ตัวเลขฝั่ง "จริง" ต้องนับจากสิ่งที่หน้างานกดบันทึกเท่านั้น — ไม่มีตัวเลขเดา/เจนจาก AI
//   ตัวเลขฝั่ง "แผน" = เส้นเทียบ (มาจากแผนงานของโครงการ) และบอกที่มาเสมอ
//
// ที่มาข้อมูล:
//   จริง · คน (โฟร์แมน/SE/PM/อื่นๆ) = ตาราง checkins (หน้า "เช็คอิน/ลงเวลา")
//   จริง · ทีมช่าง = activity_logs source='team_checkin' (ปุ่มทีมเข้าหน้างานในหน้า "รายงานประจำวัน")
//   แผน  = tasks ที่มีวันเริ่ม-จบ (งานลงมือหน้างาน kind='site' ถ้ามี) → ไม่มีก็ ff_plans (รายสัปดาห์)
//          → ไม่มีก็ ช่วงวันเริ่ม-จบของโครงการ
//   มาตรฐาน (ความรู้ผู้จัดการ) = projects.settings.attendance_std เช่น { "foreman": 100, "pm": 40 }
//          = ร้อยละของวันหน้างานตามแผนที่บทบาทนั้นควรอยู่ · ไม่ตั้ง = ไม่แสดง (ไม่เดาให้)
//
// ไม่มีตัวเลขเงินในคำสั่งนี้
// ============================================================

import type { Env } from '../lib/env.ts';
import { queryAll, queryFirst, pidOf, projectScope, fmtDate } from '../lib/db.ts';
import { todayStr } from '../lib/time.ts';

export type WorkWeek = 'mon-fri' | 'mon-sat' | 'mon-sun';

const DAY_MS = 86400000;
const toMs = (d: string) => Date.parse(d + 'T00:00:00Z');
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isYmd = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

export function parseSettings(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try { const o = JSON.parse(String(raw || '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

// วันทำงานของโครงการ: ตั้งตรงที่ settings.work_week · ไม่ตั้ง → อ่านจากกฎนิติ (site_rules.days)
// "จันทร์–ศุกร์" = จ.–ศ. · ไม่มีข้อมูล = จ.–ส. (ช่างบ้านทั่วไปหยุดอาทิตย์)
export function workWeekOf(settings: Record<string, unknown>): WorkWeek {
  const w = String(settings.work_week || '').trim();
  if (w === 'mon-fri' || w === 'mon-sat' || w === 'mon-sun') return w;
  const rules = (settings.site_rules || {}) as Record<string, unknown>;
  const days = String(rules.days || '');
  if (/จันทร์\s*[–\-ถึง]+\s*ศุกร์/.test(days)) return 'mon-fri';
  return 'mon-sat';
}

export function isWorkDay(d: string, ww: WorkWeek): boolean {
  const dow = new Date(toMs(d)).getUTCDay(); // 0 = อาทิตย์
  if (ww === 'mon-sun') return true;
  if (ww === 'mon-sat') return dow !== 0;
  return dow !== 0 && dow !== 6;
}

// รวมช่วงวัน → ชุดวันทำงาน (ตัดวันหยุดตาม work week)
export function planDaySet(ranges: { s: string; e: string }[], ww: WorkWeek): Set<string> {
  const out = new Set<string>();
  for (const r of ranges) {
    if (!isYmd(r.s) || !isYmd(r.e)) continue;
    let a = toMs(r.s), b = toMs(r.e);
    if (b < a) [a, b] = [b, a];
    if ((b - a) / DAY_MS > 1500) continue; // กันข้อมูลเพี้ยน (เกิน ~4 ปี)
    for (let t = a; t <= b; t += DAY_MS) { const d = fromMs(t); if (isWorkDay(d, ww)) out.add(d); }
  }
  return out;
}

// ff_plans เก็บเป็น "สัปดาห์ที่" นับจากวันเริ่มโครงการ (1 = สัปดาห์แรก)
export function weekRanges(start: string, plans: { start_week: number; end_week: number }[]): { s: string; e: string }[] {
  if (!isYmd(start)) return [];
  const base = toMs(start);
  return plans
    .filter((p) => Number(p.start_week) >= 1 && Number(p.end_week) >= Number(p.start_week))
    .map((p) => ({ s: fromMs(base + (Number(p.start_week) - 1) * 7 * DAY_MS), e: fromMs(base + (Number(p.end_week) * 7 - 1) * DAY_MS) }));
}

// บทบาทจากหลายแหล่ง → คีย์เดียว
export function roleKey(r: unknown): string {
  const s = String(r || '').trim().toLowerCase();
  if (!s) return 'other';
  if (s === 'pm' || s.includes('project manager') || s.includes('ผู้จัดการ')) return 'pm';
  if (s === 'site_engineer' || s === 'se' || s.includes('engineer') || s.includes('วิศวกร')) return 'site_engineer';
  if (s === 'foreman' || s.includes('โฟร์แมน') || s.includes('ผู้คุม')) return 'foreman';
  return s;
}

type CheckinLite = { staff_id: string; staff_name: string; role: string; date: string; location_type: string };
type TeamLog = { date: string; team_id: string; team_name: string; worker_count: number | null; action: string };

export function summarize(opts: {
  today: string;
  plan: Set<string>;
  checkins: CheckinLite[];
  assigned: { staff_id: string; name: string; role: string }[];
  teamLogs: TeamLog[];
}) {
  const { today, plan, checkins, assigned, teamLogs } = opts;
  const planToDate = [...plan].filter((d) => d <= today).length;

  // ── คน ──
  const people: Record<string, { staff_id: string; name: string; role: string; onsite: Set<string>; offsite: Set<string>; last: string }> = {};
  const keyOf = (id: string, name: string) => (id || '').trim() || 'N:' + (name || '?').trim();
  for (const a of assigned) {
    const k = keyOf(a.staff_id, a.name);
    people[k] = people[k] || { staff_id: a.staff_id, name: a.name, role: roleKey(a.role), onsite: new Set(), offsite: new Set(), last: '' };
  }
  for (const c of checkins) {
    if (!isYmd(c.date) || c.date > today) continue;
    const k = keyOf(c.staff_id, c.staff_name);
    const p = people[k] || (people[k] = { staff_id: c.staff_id, name: c.staff_name, role: roleKey(c.role), onsite: new Set(), offsite: new Set(), last: '' });
    if (p.role === 'other' && c.role) p.role = roleKey(c.role);
    (c.location_type === 'offsite' ? p.offsite : p.onsite).add(c.date);
    if (c.date > p.last) p.last = c.date;
  }
  // วันเดียวกันมีทั้งในไซต์และนอกไซต์ → นับเป็นวันในไซต์
  for (const p of Object.values(people)) for (const d of p.onsite) p.offsite.delete(d);

  const peopleArr = Object.values(people).map((p) => ({
    staff_id: p.staff_id, name: p.name, role: p.role,
    days_onsite: p.onsite.size, days_offsite: p.offsite.size, last_date: p.last,
    days_onsite_on_plan: [...p.onsite].filter((d) => plan.has(d)).length,
  })).sort((a, b) => a.role.localeCompare(b.role) || b.days_onsite - a.days_onsite || a.name.localeCompare(b.name, 'th'));

  const roleMap: Record<string, { role: string; people: number; person_days: number; days_any: Set<string> }> = {};
  for (const p of Object.values(people)) {
    const r = roleMap[p.role] || (roleMap[p.role] = { role: p.role, people: 0, person_days: 0, days_any: new Set() });
    r.people += 1; r.person_days += p.onsite.size; for (const d of p.onsite) r.days_any.add(d);
  }
  const roles = Object.values(roleMap).map((r) => ({ role: r.role, people: r.people, person_days: r.person_days, days_any: r.days_any.size }));

  // ── ทีมช่าง (เช็คอินทีมในรายงานประจำวัน) ── แถวล่าสุดของทีม+วัน คือสถานะจริง (บันทึกเดิมถูกอัปเดตทับ)
  const teamDay: Record<string, TeamLog> = {};
  for (const l of teamLogs) { if (isYmd(l.date) && l.date <= today && l.team_id) teamDay[l.team_id + '|' + l.date] = l; }
  const teams: Record<string, { team_id: string; name: string; days: Set<string>; man_days: number; days_no_count: number }> = {};
  const crewDays = new Set<string>();
  let manDays = 0, noCount = 0;
  for (const l of Object.values(teamDay)) {
    // 'out' = แตะชิปทีมซ้ำในหน้ารายงานประจำวัน = "ยกเลิกเช็คอิน" (ไม่ใช่ออกจากหน้างาน) → ไม่นับ
    //   ตรงกับ daily.ts (teams_onsite ข้าม action='out') · แถวเดียวต่อทีม+วัน ถูกเขียนทับเป็นสถานะล่าสุด
    if (l.action === 'out') continue;
    const t = teams[l.team_id] || (teams[l.team_id] = { team_id: l.team_id, name: l.team_name || l.team_id, days: new Set(), man_days: 0, days_no_count: 0 });
    t.days.add(l.date); crewDays.add(l.date);
    if (l.worker_count == null || isNaN(l.worker_count)) { t.days_no_count += 1; noCount += 1; } else { t.man_days += l.worker_count; manDays += l.worker_count; }
  }
  const teamsArr = Object.values(teams).map((t) => ({ team_id: t.team_id, name: t.name, days: t.days.size, man_days: t.man_days, days_no_count: t.days_no_count }))
    .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name, 'th'));

  return {
    plan_days_total: plan.size,
    plan_days_to_date: planToDate,
    roles,
    people: peopleArr,
    crew: { days_any: crewDays.size, man_days: manDays, days_no_count: noCount, teams: teamsArr },
  };
}

export async function getSiteAttendance(env: Env, p: Record<string, unknown>): Promise<unknown> {
  const pid = pidOf(p);
  const today = isYmd(p.today) ? String(p.today) : todayStr();
  const proj = await queryFirst<{ start_date: string; end_date: string; settings: string }>(env, 'SELECT start_date, end_date, settings FROM projects WHERE project_id = ?', pid);
  const settings = parseSettings(proj?.settings);
  const ww = workWeekOf(settings);
  const scope = projectScope(pid);

  // ── แผน ──
  let source = 'none';
  let ranges: { s: string; e: string }[] = [];
  try {
    const rows = await queryAll<{ start_date: string; end_date: string; kind: string }>(env, `SELECT start_date, end_date, kind FROM tasks WHERE ${scope.sql}`, ...scope.binds);
    const dated = rows.map((r) => ({ s: fmtDate(r.start_date), e: fmtDate(r.end_date), kind: String(r.kind || '') })).filter((r) => isYmd(r.s) && isYmd(r.e));
    const site = dated.filter((r) => r.kind === 'site');
    if (site.length) { ranges = site; source = 'tasks_site'; } else if (dated.length) { ranges = dated; source = 'tasks'; }
  } catch { /* ไม่มีคอลัมน์ kind ในฐานเก่า → ข้าม */ }
  if (!ranges.length) {
    try {
      const fp = await queryAll<{ start_week: number; end_week: number }>(env, 'SELECT start_week, end_week FROM ff_plans WHERE project_id = ?', pid);
      ranges = weekRanges(fmtDate(proj?.start_date), fp);
      if (ranges.length) source = 'ff_plans';
    } catch { /* ignore */ }
  }
  if (!ranges.length && isYmd(fmtDate(proj?.start_date)) && isYmd(fmtDate(proj?.end_date))) {
    ranges = [{ s: fmtDate(proj?.start_date), e: fmtDate(proj?.end_date) }];
    source = 'project_dates';
  }
  const plan = planDaySet(ranges, ww);
  const planSorted = [...plan].sort();

  // ── จริง ──
  let checkins: CheckinLite[] = [];
  try {
    const rows = await queryAll<Record<string, unknown>>(env, `SELECT staff_id, staff_name, role, date, location_type FROM checkins WHERE ${scope.sql}`, ...scope.binds);
    checkins = rows.map((r) => ({ staff_id: String(r.staff_id || ''), staff_name: String(r.staff_name || ''), role: String(r.role || ''), date: fmtDate(r.date), location_type: String(r.location_type || '') }));
  } catch (e) { console.warn('[attendance] checkins', e); }

  let assigned: { staff_id: string; name: string; role: string }[] = [];
  try {
    const rows = await queryAll<Record<string, unknown>>(env,
      `SELECT ps.staff_id, s.name, COALESCE(NULLIF(s.auth_role,''), ps.role_in_project, s.role) AS role
         FROM project_staff ps LEFT JOIN staff s ON s.staff_id = ps.staff_id
        WHERE ps.project_id = ? AND (ps.active IS NULL OR ps.active = '' OR LOWER(ps.active) IN ('true','1','yes','y','active'))`, pid);
    assigned = rows.map((r) => ({ staff_id: String(r.staff_id || ''), name: String(r.name || r.staff_id || ''), role: String(r.role || '') }));
  } catch { /* ignore */ }

  let teamLogs: TeamLog[] = [];
  try {
    const rows = await queryAll<Record<string, unknown>>(env, `SELECT date, meta_json FROM activity_logs WHERE ${scope.sql} AND type='auto' AND source='team_checkin' ORDER BY row_id`, ...scope.binds);
    teamLogs = rows.map((r) => {
      let m: Record<string, unknown> = {};
      try { m = JSON.parse(String(r.meta_json || '{}')); } catch { m = {}; }
      const wc = m.worker_count == null || m.worker_count === '' ? null : Number(m.worker_count);
      return { date: fmtDate(r.date), team_id: String(m.team_id || '').trim(), team_name: String(m.team_name || ''), worker_count: wc !== null && !isNaN(wc) ? wc : null, action: String(m.action || 'in') };
    });
  } catch (e) { console.warn('[attendance] team_checkin', e); }

  const std = (settings.attendance_std && typeof settings.attendance_std === 'object') ? settings.attendance_std as Record<string, unknown> : {};
  const stdClean: Record<string, number> = {};
  for (const [k, v] of Object.entries(std)) { const n = Number(v); if (!isNaN(n) && n >= 0 && n <= 100) stdClean[roleKey(k) === 'other' ? k : roleKey(k)] = n; }

  return {
    project_id: pid,
    today,
    work_week: ww,
    plan: { source, first: planSorted[0] || '', last: planSorted[planSorted.length - 1] || '' },
    std: stdClean,
    ...summarize({ today, plan, checkins, assigned, teamLogs }),
  };
}
