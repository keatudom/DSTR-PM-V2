// ============================================================
// pm.ts — หน้า PM / ผู้บริหาร ชั้น 2–3 (2026-12-23)
//
// ชั้น 2: ภาพรวม · งวดที่เบิกได้ · ใบขอซื้อ → อนุมัติ → ใบสั่งซื้อ → จ่ายแล้ว · ของที่จะมาไม่ทัน
//         · งาน 2 สัปดาห์ · ปัญหาเปิด · แกนต์แผนจริงเทียบแผนลูกค้า
// ชั้น 3: เงินสดจริงเทียบแผน (ทุกแบบงวด) · ต้นทุนจริงเทียบประเมินรายรหัส
//
// กติกา:
//   - ทุกคำสั่งอยู่ใน TOKEN_REQUIRED · pm_bundle ต้องมีสิทธิ์ FINANCE (มีตัวเลขเงิน)
//   - ไม่มีตัวเลขเงินในโค้ด — ทุกยอดมาจากฐานข้อมูล (นำเข้าจากไฟล์ประเมิน หรือบันทึกจริง)
//   - ทุกคำสั่งต้องส่ง project_id มาเอง
// ============================================================
import type { Env } from '../lib/env.ts';
import type { TokenPayload } from '../lib/auth.ts';
import { queryAll, queryFirst, exec } from '../lib/db.ts';
import { nextId } from '../lib/ids.ts';
import { todayStr, nowStr } from '../lib/time.ts';
import { requirePid, parseSettings, isDate } from './site.ts';

type P = Record<string, unknown>;
type Row = Record<string, unknown>;

// ── ตัวช่วยบริสุทธิ์ ───────────────────────────────────────

export function addDays(d: string, n: number): string {
  const t = new Date(d + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0);
const round2 = (v: number) => Math.round(v * 100) / 100;

export interface MsLite { milestone_id: string; status?: unknown }
export interface LinkLite { milestone_id: string; task_id: string }
export interface TaskMini { id: string; name?: unknown; status?: unknown; end_date?: unknown }

// งวดเบิกได้ = งานที่ผูกไว้เสร็จครบทุกงาน และงวดยังไม่ได้เบิก/รับเงิน
export function claimState(ms: MsLite, links: LinkLite[], tasks: Map<string, TaskMini>):
  { ready: boolean; done: number; total: number; waiting: { id: string; name: string; end_date: string }[] } {
  const mine = links.filter((l) => l.milestone_id === ms.milestone_id);
  const waiting: { id: string; name: string; end_date: string }[] = [];
  let done = 0;
  for (const l of mine) {
    const t = tasks.get(l.task_id);
    if (t && String(t.status) === 'Done') done++;
    else waiting.push({ id: l.task_id, name: String(t?.name || l.task_id), end_date: String(t?.end_date || '') });
  }
  const st = String(ms.status || 'pending');
  return { ready: mine.length > 0 && done === mine.length && st === 'pending', done, total: mine.length, waiting };
}

export interface PrRisk { level: 'late' | 'soon' | 'chase' | 'ok' | 'done'; order_by: string; eta: string; days: number }

// ความเสี่ยงของมาไม่ทัน
//   ยังไม่สั่ง: วันสุดท้ายที่ต้องสั่ง = วันต้องใช้ − ระยะรอของที่วางแผน → เลยแล้ว = late · ภายใน 7 วัน = soon
//   สั่งแล้ว: วันของถึงโดยประมาณ = วันสั่ง + ระยะรอ → เกินวันต้องใช้ = late
export function prRisk(pr: Row, poDate: string, today: string): PrRisk {
  const st = String(pr.status || '');
  const need = String(pr.need_date || '');
  const lead = num(pr.lead_plan) || num(pr.lead_said);
  if (st === 'received' || st === 'cancelled') return { level: 'done', order_by: '', eta: '', days: 0 };
  if (!isDate(need)) return { level: 'ok', order_by: '', eta: '', days: 0 };
  if (st === 'ordered' && isDate(poDate)) {
    const eta = addDays(poDate, lead);
    const d = daysBetween(eta, need);
    // เลยวันต้องใช้แล้วของยังไม่เข้า = ไม่ทันแน่นอน · เลยวันที่ร้านควรส่ง = ต้องตามร้าน
    if (d < 0 || today > need) return { level: 'late', order_by: '', eta, days: Math.min(d, daysBetween(today, need)) };
    return { level: today > eta ? 'chase' : 'ok', order_by: '', eta, days: d };
  }
  const orderBy = addDays(need, -lead);
  const d = daysBetween(today, orderBy);
  return { level: d < 0 ? 'late' : d <= 7 ? 'soon' : 'ok', order_by: orderBy, eta: '', days: d };
}

export interface CashPoint { date: string; balance: number }

// สรุปแบบงวด: เงินสดต่ำสุด + วันที่ + ปลายทาง (ใช้เทียบแบบงวดหลายแบบ)
export function schemeSummary(points: CashPoint[]): { min: number; min_date: string; end: number; neg_days: number } {
  if (!points.length) return { min: 0, min_date: '', end: 0, neg_days: 0 };
  let min = points[0];
  let neg = 0;
  for (const p of points) {
    if (p.balance < min.balance) min = p;
    if (p.balance < 0) neg++;
  }
  return { min: round2(min.balance), min_date: min.date, end: round2(points[points.length - 1].balance), neg_days: neg };
}

export interface CashEntry { date: string; direction: string; amount: number }

// เงินสดจริงสะสมรายวัน (เริ่ม 0) จากรายการรับ-จ่ายจริง
export function actualSeries(entries: CashEntry[]): CashPoint[] {
  const byDay = new Map<string, number>();
  for (const e of entries) {
    const v = (e.direction === 'in' ? 1 : -1) * num(e.amount);
    byDay.set(e.date, (byDay.get(e.date) || 0) + v);
  }
  let bal = 0;
  return [...byDay.keys()].sort().map((d) => {
    bal += byDay.get(d) || 0;
    return { date: d, balance: round2(bal) };
  });
}

// ต้นทุนจริงรายรหัส: รายการจ่ายที่ผูกรหัสตรง (ref_type=ff) + ใบสั่งซื้อที่จ่ายแล้ว ปันตามรหัสในใบขอซื้อ
export function actualByCode(
  entries: { direction: string; amount: number; ref_type?: unknown; ref_id?: unknown; category?: unknown }[],
  paidPo: { po_id: string; amount: number }[],
  prsOfPo: Map<string, { codes: string[]; est_cost: number }[]>,
): Map<string, { mat: number; other: number }> {
  const out = new Map<string, { mat: number; other: number }>();
  const add = (code: string, bucket: 'mat' | 'other', v: number) => {
    const r = out.get(code) || { mat: 0, other: 0 };
    r[bucket] += v;
    out.set(code, r);
  };
  for (const e of entries) {
    if (e.direction !== 'out') continue;
    const rt = String(e.ref_type || '');
    if (rt === 'po' || rt === 'milestone') continue; // ใบสั่งซื้อปันด้านล่าง · งวดเป็นเงินเข้า
    const code = rt === 'ff' && e.ref_id ? String(e.ref_id) : NO_CODE;
    add(code, String(e.category) === 'mat' ? 'mat' : 'other', num(e.amount));
  }
  for (const po of paidPo) {
    const prs = prsOfPo.get(po.po_id) || [];
    const parts: { code: string; w: number }[] = prs.length ? [] : [{ code: NO_CODE, w: 1 }]; // ใบไม่มีใบขอซื้อผูก → ไม่ให้ต้นทุนหาย
    for (const pr of prs) {
      const codes = pr.codes.length ? pr.codes : [NO_CODE];
      const w = (pr.est_cost > 0 ? pr.est_cost : 1) / codes.length;
      for (const c of codes) parts.push({ code: c, w });
    }
    const tot = parts.reduce((s, x) => s + x.w, 0) || 1;
    const satang = Math.round(num(po.amount) * 100);
    let left = satang;
    parts.forEach((x, i) => {
      const share = i === parts.length - 1 ? left : Math.floor(satang * x.w / tot); // เศษสตางค์ไปรหัสสุดท้าย
      left -= share;
      add(x.code, 'mat', share / 100);
    });
  }
  return out;
}

export const NO_CODE = '(ไม่ระบุรหัส)';

export function parseCodes(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const v = JSON.parse(String(raw || '[]'));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

// ── ตัวช่วยฐานข้อมูล ────────────────────────────────────────

function actorName(p: P): string {
  const a = (p.__actor as TokenPayload | null) ?? null;
  return a ? String(a.name || a.email || a.sid || '') : '';
}

const stmt = (env: Env, sql: string, ...params: unknown[]) => env.DB.prepare(sql).bind(...params);
const changes = (r: D1Result | undefined) => Number(r?.meta?.changes || 0);
// ยอดเงินจากช่องกรอก: ตัวเลข ทศนิยมไม่เกิน 2 ตำแหน่ง คั่นหลักพันได้เฉพาะรูปแบบถูกต้อง (1,500.25) · ไม่เกินหมื่นล้าน
export function money2(v: unknown): number {
  // ตัวเลขตรงแปลงเป็นข้อความแล้วตรวจด้วยกติกาเดียวกัน (1e-9 / 1.005 / ติดลบ ไม่ผ่าน · ไม่ปัดเงียบ)
  const t = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : typeof v === 'string' ? v.trim() : ''; // รับเฉพาะตัวเลข/ข้อความ
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(t)) return NaN;
  const n = Number(t.replace(/,/g, ''));
  return n < 1e10 ? Math.round(n * 100) / 100 : NaN;
}
const uniq = (a: unknown): string[] => (Array.isArray(a) ? [...new Set(a.map(String).filter(Boolean))] : []);

async function projectRow(env: Env, pid: string): Promise<Row> {
  const row = await queryFirst<Row>(env, 'SELECT * FROM projects WHERE project_id = ?', pid);
  if (!row) throw new Error('ไม่พบโครงการ ' + pid);
  return row;
}

// ── คำสั่ง: ภาพรวมทั้งหมดในครั้งเดียว ───────────────────────

export async function pmBundle(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const today = isDate(p.date) ? String(p.date) : todayStr();
  const proj = await projectRow(env, pid);
  const settings = parseSettings(proj.settings);
  const plan = String(settings.plan || 'p6');

  // งาน
  const tasks = await queryAll<Row>(env,
    `SELECT id, ff_code, zone, name, status, start_date, end_date, done_date, plan_key, preds, team, kind, base_start, base_end
       FROM tasks WHERE project_id = ? ORDER BY start_date, id`, pid);
  const taskMap = new Map(tasks.map((t) => [String(t.id), t as unknown as TaskMini]));
  const work = tasks.filter((t) => t.kind !== 'ms');
  const doneN = work.filter((t) => t.status === 'Done').length;
  const late = work.filter((t) => t.status !== 'Done' && String(t.end_date) < today);
  const h14 = addDays(today, 14);
  const next14 = work.filter((t) => t.status !== 'Done' && String(t.start_date) <= h14 && String(t.end_date) >= today);
  const planEnd = tasks.reduce((m, t) => (String(t.end_date) > m ? String(t.end_date) : m), '');
  const baseEnd = tasks.reduce((m, t) => (String(t.base_end) > m ? String(t.base_end) : m), '');

  // งวดลูกค้า
  const milestones = await queryAll<Row>(env,
    `SELECT milestone_id, seq, name, condition, pct, amount, status, paid_amount, paid_date, plan_date, plan_recv_date, notes
       FROM milestones WHERE project_id = ? ORDER BY seq`, pid);
  const links = await queryAll<LinkLite & Row>(env, 'SELECT milestone_id, task_id FROM claim_links WHERE project_id = ?', pid);
  const ms: (Row & ReturnType<typeof claimState>)[] = milestones.map((m) => ({ ...m, ...claimState(m as unknown as MsLite, links, taskMap) }));
  const contractRow = await queryFirst<Row>(env,
    "SELECT value FROM contracts WHERE project_id = ? AND party = 'client' AND status = 'active' ORDER BY created_at LIMIT 1", pid);
  const contractValue = num(contractRow?.value) || milestones.reduce((s, m) => s + num(m.amount), 0);
  const received = milestones.reduce((s, m) =>
    s + (m.status === 'paid' && String(m.paid_date || '') <= today ? num(m.paid_amount) || num(m.amount) : 0), 0);

  // จัดซื้อ
  const prs = await queryAll<Row>(env,
    `SELECT pr_id, name, type, type_label, codes, qty, unit, est_cost, lead_said, lead_plan, gate, plan_pr_date, plan_po_date,
            plan_pay_date, need_date, need_task, slack, credit_group, flags, status, source, requested_by, requested_at, note, po_id
       FROM purchase_requests WHERE project_id = ? ORDER BY need_date, pr_id`, pid);
  const pos = await queryAll<Row>(env,
    `SELECT po_id, supplier_name, po_date, amount, credit_days, pay_due, paid_date, status, approved_by, notes, created_by, created_at
       FROM purchase_orders WHERE project_id = ? ORDER BY po_date DESC, po_id DESC`, pid);
  const poDate = new Map(pos.map((o) => [String(o.po_id), String(o.po_date || '')]));
  const prOut = prs.map((r) => ({ ...r, codes: parseCodes(r.codes), risk: prRisk(r, poDate.get(String(r.po_id)) || '', today) }));
  const prCount: Record<string, number> = {};
  for (const r of prs) prCount[String(r.status)] = (prCount[String(r.status)] || 0) + 1;

  // เงินสด: แผนทุกแบบงวด + จริง
  const cashRows = await queryAll<Row>(env,
    'SELECT scheme, date, balance FROM cash_plan WHERE project_id = ? AND plan = ? ORDER BY scheme, date', pid, plan);
  const schemes: Record<string, CashPoint[]> = {};
  for (const r of cashRows) (schemes[String(r.scheme)] ||= []).push({ date: String(r.date), balance: num(r.balance) });
  const schemeNames = Object.keys(schemes);
  const scheme = String(settings.scheme || (schemes.balanced ? 'balanced' : schemeNames[0] || ''));
  const entries = await queryAll<Row>(env,
    `SELECT entry_id, date, direction, category, amount, ref_type, ref_id, note, created_by, created_at
       FROM cash_entries WHERE project_id = ? ORDER BY date, entry_id`, pid);
  // ดูย้อนหลัง: นับเฉพาะรายการถึงวันที่ดู (รายการทั้งหมดยังส่งไปให้ตารางรายการเงิน)
  const entriesAsOf = entries.filter((e) => String(e.date) <= today);
  const actual = actualSeries(entriesAsOf as unknown as CashEntry[]);
  const actualToday = actual.length ? actual[actual.length - 1].balance : 0;
  const planPts = schemes[scheme] || [];
  const planToday = [...planPts].reverse().find((x) => x.date <= today);

  // ต้นทุน: ประเมิน (cost_lines) เทียบจริง
  const costRows = await queryAll<Row>(env,
    'SELECT ff_code, bucket, amount, version_label FROM cost_lines WHERE project_id = ?', pid);
  const est = new Map<string, Record<string, number>>();
  let version = '';
  for (const r of costRows) {
    const o = est.get(String(r.ff_code)) || {};
    o[String(r.bucket)] = num(r.amount);
    est.set(String(r.ff_code), o);
    version = String(r.version_label || version);
  }
  const paidPo = pos.filter((o) => o.status === 'paid' && String(o.paid_date || '') <= today).map((o) => ({ po_id: String(o.po_id), amount: num(o.amount) }));
  const prsOfPo = new Map<string, { codes: string[]; est_cost: number }[]>();
  for (const r of prs) {
    if (!r.po_id) continue;
    const arr = prsOfPo.get(String(r.po_id)) || [];
    arr.push({ codes: parseCodes(r.codes), est_cost: num(r.est_cost) });
    prsOfPo.set(String(r.po_id), arr);
  }
  const act = actualByCode(entriesAsOf as never, paidPo, prsOfPo);
  const codeNames = new Map<string, string>();
  const ffRows = await queryAll<Row>(env, 'SELECT code, name, zone FROM ff_items WHERE project_id = ?', pid);
  for (const r of ffRows) codeNames.set(String(r.code), String(r.name || ''));
  const allCodes = new Set([...est.keys(), ...act.keys()]);
  const cost = [...allCodes].sort().map((code) => {
    const e = est.get(code) || {};
    const a = act.get(code) || { mat: 0, other: 0 };
    const estCost = num(e.mat) + num(e.sub) + num(e.site) + num(e.mgmt);
    return {
      ff_code: code, name: codeNames.get(code) || '',
      est_mat: round2(num(e.mat)), est_sub: round2(num(e.sub)), est_site: round2(num(e.site)), est_mgmt: round2(num(e.mgmt)),
      est_cost: round2(estCost), price: round2(num(e.price)),
      act_mat: round2(a.mat), act_other: round2(a.other), act_cost: round2(a.mat + a.other),
    };
  });

  // ปัญหาเปิด
  const issues = await queryAll<Row>(env,
    `SELECT issue_id, date, ff_code, task_id, text, photo_url, severity, status, created_by, created_at
       FROM site_issues WHERE project_id = ? AND status = 'open' ORDER BY severity DESC, created_at DESC`, pid);

  const estTotal = cost.reduce((s, c) => s + c.est_cost, 0);
  const actTotal = cost.reduce((s, c) => s + c.act_cost, 0);
  const sumBy = (k: 'est_mat' | 'est_sub' | 'est_site' | 'est_mgmt' | 'price') => round2(cost.reduce((s, c) => s + c[k], 0));

  return {
    project: {
      id: pid, name: proj.name, client: proj.client, quote_no: proj.quote_no,
      hand_date: settings.hand_date || proj.end_date || '', plan, base_plan: settings.base_plan || '',
      source_version: settings.source_version || version, scheme,
    },
    today,
    real_today: todayStr(),
    kpi: {
      contract_value: round2(contractValue), received: round2(received),
      claimable_now: round2(ms.filter((m) => m.ready).reduce((s, m) => s + num(m.amount), 0)),
      cash_plan_today: planToday ? planToday.balance : null,
      cash_actual_today: actualToday,
      cash_min: schemeSummary(planPts),
      progress: { done: doneN, total: work.length }, late: late.length,
      plan_end: planEnd, base_end: baseEnd, buffer_days: planEnd && baseEnd ? daysBetween(planEnd, baseEnd) : null,
      pr: prCount,
      pr_late: prOut.filter((r) => r.risk.level === 'late').length,
      pr_soon: prOut.filter((r) => r.risk.level === 'soon').length,
      pr_chase: prOut.filter((r) => r.risk.level === 'chase').length,
      po_unpaid: round2(pos.filter((o) => o.status !== 'paid' && o.status !== 'cancelled').reduce((s, o) => s + num(o.amount), 0)),
      issues_open: issues.length, issues_urgent: issues.filter((i) => i.severity === 'urgent').length,
      est_cost: round2(estTotal), act_cost: round2(actTotal),
      est_split: { mat: sumBy('est_mat'), sub: sumBy('est_sub'), site: sumBy('est_site'), mgmt: sumBy('est_mgmt'), price: sumBy('price') },
    },
    milestones: ms,
    tasks: tasks.map((t) => ({ ...t, late: t.status !== 'Done' && t.kind !== 'ms' && String(t.end_date) < today })),
    next14: next14.map((t) => t.id),
    purchase: prOut,
    orders: pos,
    cash: {
      schemes: Object.fromEntries(schemeNames.map((s) => [s, { points: schemes[s], ...schemeSummary(schemes[s]) }])),
      labels: (settings.scheme_labels as Record<string, string>) || {},
      actual,
      actual_count: entriesAsOf.length,
      entries,
    },
    cost,
    issues,
    notes: {
      levers: Array.isArray(settings.levers) ? settings.levers : [],
      assumptions: Array.isArray(settings.assumptions) ? settings.assumptions : [],
    },
  };
}

// บันทึกไม่สำเร็จ → บอกสาเหตุจริงจากสถานะล่าสุด
async function whyNot(env: Env, pid: string, kind: 'po' | 'milestone', id: string): Promise<string> {
  const doc = kind === 'po'
    ? await queryFirst<Row>(env, 'SELECT status FROM purchase_orders WHERE po_id = ? AND project_id = ?', id, pid)
    : await queryFirst<Row>(env, 'SELECT status FROM milestones WHERE milestone_id = ? AND project_id = ?', id, pid);
  const ref = await queryFirst<Row>(env, 'SELECT COUNT(*) AS n FROM cash_entries WHERE project_id = ? AND ref_type = ? AND ref_id = ?', pid, kind, id);
  const st = String(doc?.status || '');
  if (st === 'paid') return kind === 'po' ? 'ใบสั่งซื้อนี้บันทึกจ่ายแล้ว' : 'งวดนี้บันทึกรับเงินแล้ว';
  if (st === 'cancelled') return 'ใบสั่งซื้อนี้ถูกยกเลิกไปแล้ว — โหลดหน้าใหม่';
  if (kind === 'po') {
    const got = await queryFirst<Row>(env, "SELECT COUNT(*) AS n FROM purchase_requests WHERE po_id = ? AND project_id = ? AND status = 'received'", id, pid);
    if (num(got?.n) > 0) return 'หน้างานรับของในใบนี้แล้ว ' + num(got?.n) + ' รายการ — ยกเลิกไม่ได้ ให้บันทึกจ่ายตามจริง';
  }
  if (num(ref?.n) > 0) return 'มีรายการเงินอ้างอิง' + (kind === 'po' ? 'ใบนี้' : 'งวดนี้') + 'อยู่แล้ว แต่ยังไม่ปิด — ตรวจยอดในรายการเงินจริงก่อน';
  return 'สถานะเปลี่ยนไปแล้ว (' + (st || 'ไม่พบ') + ') — โหลดหน้าใหม่';
}

// ── คำสั่ง: จัดซื้อ ─────────────────────────────────────────

async function prOf(env: Env, pid: string, id: unknown): Promise<Row> {
  const r = await queryFirst<Row>(env, 'SELECT * FROM purchase_requests WHERE pr_id = ? AND project_id = ?', String(id || ''), pid);
  if (!r) throw new Error('ไม่พบใบขอซื้อ ' + String(id || ''));
  return r;
}

async function prsOf(env: Env, pid: string, ids: string[]): Promise<Row[]> {
  const rows = await queryAll<Row>(env,
    'SELECT pr_id, name, status FROM purchase_requests WHERE project_id = ? AND pr_id IN (SELECT value FROM json_each(?))',
    pid, JSON.stringify(ids));
  const got = new Set(rows.map((r) => String(r.pr_id)));
  const miss = ids.filter((id) => !got.has(id));
  if (miss.length) throw new Error('ไม่พบใบขอซื้อ ' + miss.slice(0, 5).join(', '));
  return rows;
}

// อนุมัติใบขอซื้อ (หลายใบได้)
export async function approvePr(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const ids = Array.isArray(p.pr_ids) ? uniq(p.pr_ids) : p.pr_id ? [String(p.pr_id)] : [];
  if (!ids.length) throw new Error('ต้องเลือกใบขอซื้ออย่างน้อย 1 ใบ');
  const who = actorName(p);
  const bad = (await prsOf(env, pid, ids)).filter((r) => !['planned', 'requested'].includes(String(r.status)));
  if (bad.length) throw new Error(`${bad.map((r) => r.pr_id).slice(0, 5).join(', ')} สถานะ ${bad[0].status} อนุมัติไม่ได้ — ไม่ได้บันทึกใบใดเลย`);
  const res = await exec(env,
    `UPDATE purchase_requests SET status = 'approved', note = TRIM(COALESCE(note, '') || ' · อนุมัติโดย ' || ?)
      WHERE project_id = ? AND status IN ('planned', 'requested') AND pr_id IN (SELECT value FROM json_each(?))`,
    who, pid, JSON.stringify(ids));
  const n = changes(res);
  return { ok: true, approved: n, skipped: ids.length - n };
}

export async function cancelPr(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const r = await prOf(env, pid, p.pr_id);
  if (['ordered', 'received'].includes(String(r.status))) throw new Error('ออกใบสั่งซื้อแล้ว ยกเลิกที่ใบสั่งซื้อแทน');
  const res = await exec(env,
    `UPDATE purchase_requests SET status = 'cancelled', note = TRIM(COALESCE(note, '') || ' · ยกเลิก: ' || ?)
      WHERE pr_id = ? AND project_id = ? AND status NOT IN ('ordered', 'received', 'cancelled')`,
    String(p.note || actorName(p)), r.pr_id, pid);
  if (!changes(res)) throw new Error('สถานะใบขอซื้อเปลี่ยนไปแล้ว โหลดหน้าใหม่');
  return { ok: true, pr_id: r.pr_id, status: 'cancelled' };
}

// ออกใบสั่งซื้อจากใบขอซื้อที่อนุมัติแล้ว
export async function createPo(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const ids = uniq(p.pr_ids);
  if (!ids.length) throw new Error('ต้องเลือกใบขอซื้ออย่างน้อย 1 ใบ');
  const supplier = String(p.supplier_name || '').trim();
  if (!supplier) throw new Error('ต้องระบุร้าน');
  const amount = money2(p.amount);
  if (!(amount > 0)) throw new Error('ต้องระบุยอดใบสั่งซื้อเป็นตัวเลข');
  const poDate = isDate(p.po_date) ? String(p.po_date) : todayStr();
  const credit = p.credit_days === undefined || p.credit_days === '' ? 0 : Math.max(0, Math.round(Number(p.credit_days)));
  const bad = (await prsOf(env, pid, ids)).filter((r) => String(r.status) !== 'approved');
  if (bad.length) throw new Error(`ยังไม่อนุมัติ: ${bad.map((r) => r.name || r.pr_id).slice(0, 5).join(' · ')}`);
  const poId = await nextId(env, 'PO', 4);
  const idsJson = JSON.stringify(ids);
  // ชุดเดียว (ทำต่อเนื่องไม่มีคำสั่งอื่นแทรก): สร้างใบเฉพาะเมื่อใบขอซื้อยังอนุมัติอยู่ครบทุกใบ → แล้วจองใบขอซื้อเข้าใบนี้
  const res = await env.DB.batch([
    stmt(env,
      `INSERT INTO purchase_orders (po_id, project_id, supplier_id, supplier_name, po_date, amount, credit_days, pay_due, paid_date, status, approved_by, notes, created_by, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, '', 'sent', ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM purchase_requests
                WHERE project_id = ? AND status = 'approved' AND pr_id IN (SELECT value FROM json_each(?))) = ?`,
      poId, pid, String(p.supplier_id || ''), supplier, poDate, amount, credit, addDays(poDate, credit),
      actorName(p), String(p.notes || ''), actorName(p), nowStr(),
      pid, idsJson, ids.length),
    stmt(env, `UPDATE purchase_requests SET status = 'ordered', po_id = ?
                WHERE project_id = ? AND status = 'approved' AND pr_id IN (SELECT value FROM json_each(?))
                  AND EXISTS (SELECT 1 FROM purchase_orders WHERE po_id = ? AND project_id = ?)`, poId, pid, idsJson, poId, pid),
  ]);
  if (!changes(res[0])) throw new Error('มีใบขอซื้อบางใบถูกออกใบสั่งซื้อไปแล้ว — ไม่ได้บันทึก โหลดหน้าใหม่แล้วเลือกอีกครั้ง');
  return { ok: true, po_id: poId, pay_due: addDays(poDate, credit), prs: ids.length };
}

// บันทึกว่าจ่ายเงินใบสั่งซื้อแล้ว → ลงรายการเงินออกจริง
export async function setPoPaid(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const po = await queryFirst<Row>(env, 'SELECT * FROM purchase_orders WHERE po_id = ? AND project_id = ?', String(p.po_id || ''), pid);
  if (!po) throw new Error('ไม่พบใบสั่งซื้อ');
  if (po.status === 'paid') throw new Error('ใบสั่งซื้อนี้บันทึกจ่ายแล้ว');
  if (po.status === 'cancelled') throw new Error('ใบสั่งซื้อนี้ยกเลิกแล้ว');
  const day = isDate(p.paid_date) ? String(p.paid_date) : todayStr();
  const amount = num(po.amount);
  // รุ่นนี้จ่ายเต็มยอดใบเท่านั้น — ยอดในใบไม่ถูกเขียนทับ (มัดจำร้าน/จ่ายบางส่วน = งานรุ่นถัดไป)
  if (p.amount !== undefined && p.amount !== '' && !(Math.abs(money2(p.amount) - amount) < 0.005))
    throw new Error('รุ่นนี้บันทึกจ่ายได้เต็มยอดใบสั่งซื้อเท่านั้น — ถ้าจ่ายแค่บางส่วน (มัดจำร้าน) ให้รอบันทึกตอนจ่ายครบ ห้ามยกเลิกใบเพื่อลดยอด');
  if (!(amount > 0)) throw new Error('ยอดใบสั่งซื้อไม่ถูกต้อง');
  const eid = await nextId(env, 'CE', 5);
  // เปลี่ยนสถานะ + ลงเงินออกในชุดเดียว · ลงเงินได้ครั้งเดียวต่อใบ (กดซ้ำ/สองหน้าต่างไม่ซ้ำ)
  const res = await env.DB.batch([
    stmt(env, `UPDATE purchase_orders SET status = 'paid', paid_date = ?
                WHERE po_id = ? AND project_id = ? AND status NOT IN ('paid', 'cancelled')
                  AND NOT EXISTS (SELECT 1 FROM cash_entries WHERE project_id = ? AND ref_type = 'po' AND ref_id = ?)`,
      day, po.po_id, pid, pid, po.po_id),
    stmt(env,
      `INSERT INTO cash_entries (entry_id, project_id, date, direction, category, amount, ref_type, ref_id, note, created_by, created_at)
       SELECT ?, ?, ?, 'out', 'mat', ?, 'po', ?, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM cash_entries WHERE project_id = ? AND ref_type = 'po' AND ref_id = ?)
          AND EXISTS (SELECT 1 FROM purchase_orders WHERE po_id = ? AND project_id = ? AND status = 'paid' AND paid_date = ?)`,
      eid, pid, day, amount, po.po_id, 'จ่ายใบสั่งซื้อ ' + po.po_id + ' · ' + String(po.supplier_name || ''), actorName(p), nowStr(),
      pid, po.po_id, po.po_id, pid, day),
  ]);
  if (!changes(res[0])) throw new Error(await whyNot(env, pid, 'po', String(po.po_id)));
  return { ok: true, po_id: po.po_id, entry_id: changes(res[1]) ? eid : '' };
}

export async function cancelPo(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const po = await queryFirst<Row>(env, 'SELECT * FROM purchase_orders WHERE po_id = ? AND project_id = ?', String(p.po_id || ''), pid);
  if (!po) throw new Error('ไม่พบใบสั่งซื้อ');
  if (po.status === 'paid') throw new Error('จ่ายเงินแล้ว ยกเลิกไม่ได้ ให้บันทึกรับเงินคืนแทน');
  if (po.status === 'cancelled') throw new Error('ใบสั่งซื้อนี้ยกเลิกแล้ว');
  const got = await queryFirst<Row>(env,
    "SELECT COUNT(*) AS n FROM purchase_requests WHERE po_id = ? AND project_id = ? AND status = 'received'", po.po_id, pid);
  if (num(got?.n) > 0) throw new Error('หน้างานรับของในใบนี้แล้ว ' + num(got?.n) + ' รายการ — ยกเลิกไม่ได้ ให้บันทึกจ่ายตามจริง');
  const res = await env.DB.batch([
    stmt(env, `UPDATE purchase_orders SET status = 'cancelled', notes = TRIM(COALESCE(notes, '') || ' · ยกเลิก: ' || ?)
                WHERE po_id = ? AND project_id = ? AND status NOT IN ('paid', 'cancelled')
                  AND NOT EXISTS (SELECT 1 FROM purchase_requests WHERE po_id = ? AND project_id = ? AND status = 'received')
                  AND NOT EXISTS (SELECT 1 FROM cash_entries WHERE project_id = ? AND ref_type = 'po' AND ref_id = ?)`,
      String(p.note || actorName(p)), po.po_id, pid, po.po_id, pid, pid, po.po_id),
    stmt(env, `UPDATE purchase_requests SET status = 'approved', po_id = ''
                WHERE po_id = ? AND project_id = ? AND status = 'ordered'
                  AND EXISTS (SELECT 1 FROM purchase_orders WHERE po_id = ? AND project_id = ? AND status = 'cancelled')`,
      po.po_id, pid, po.po_id, pid),
  ]);
  if (!changes(res[0])) throw new Error(await whyNot(env, pid, 'po', String(po.po_id)));
  return { ok: true, po_id: po.po_id, status: 'cancelled' };
}

// ── คำสั่ง: งวดลูกค้า ───────────────────────────────────────

// เบิกงวด (claimed) หรือบันทึกรับเงิน (paid) → รับเงินลงรายการเงินเข้าจริง
export async function setMilestone(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const m = await queryFirst<Row>(env, 'SELECT * FROM milestones WHERE milestone_id = ? AND project_id = ?', String(p.milestone_id || ''), pid);
  if (!m) throw new Error('ไม่พบงวดนี้');
  const to = String(p.status || '');
  if (!['claimed', 'paid', 'pending'].includes(to)) throw new Error('สถานะงวดไม่ถูกต้อง');
  const who = actorName(p);
  // ลำดับบังคับ: ยังไม่เบิก → เบิกแล้ว → รับเงินแล้ว (ย้อนได้เฉพาะ เบิกแล้ว → ยังไม่เบิก)
  if (to === 'pending') {
    if (m.status !== 'claimed') throw new Error(m.status === 'paid' ? 'งวดนี้รับเงินแล้ว ย้อนสถานะไม่ได้' : 'งวดนี้ยังไม่ได้เบิก');
    const r = await exec(env, `UPDATE milestones SET status = 'pending', notes = TRIM(COALESCE(notes, '') || ' · ย้อนเป็นยังไม่เบิก โดย ' || ?)
                                WHERE milestone_id = ? AND project_id = ? AND status = 'claimed'
                                  AND NOT EXISTS (SELECT 1 FROM cash_entries WHERE project_id = ? AND ref_type = 'milestone' AND ref_id = ?)`,
      who, m.milestone_id, pid, pid, m.milestone_id);
    if (!changes(r)) throw new Error(await whyNot(env, pid, 'milestone', String(m.milestone_id)));
    return { ok: true, milestone_id: m.milestone_id, status: 'pending' };
  }
  if (to === 'claimed') {
    if (m.status !== 'pending') throw new Error('งวดนี้เบิกไปแล้ว');
    // งานที่ผูกยังไม่ครบ → เบิกล่วงหน้าได้เมื่อระบุเหตุผล (บันทึกชื่อผู้อนุมัติไว้ในหมายเหตุงวด)
    const links = await queryAll<LinkLite & Row>(env, 'SELECT milestone_id, task_id FROM claim_links WHERE project_id = ? AND milestone_id = ?', pid, m.milestone_id);
    const tks = await queryAll<Row>(env,
      `SELECT t.id, t.name, t.status, t.end_date FROM claim_links cl
         JOIN tasks t ON t.id = cl.task_id AND t.project_id = cl.project_id
        WHERE cl.project_id = ? AND cl.milestone_id = ?`, pid, m.milestone_id);
    const cs = claimState(m as unknown as MsLite, links, new Map(tks.map((t) => [String(t.id), t as unknown as TaskMini])));
    const why = String(p.override_note || '').trim();
    if (!cs.ready && !why) throw new Error(`งานที่ผูกกับงวดนี้ยังไม่ครบ (${cs.done}/${cs.total}) — ถ้าจะเบิกล่วงหน้าต้องระบุเหตุผล`);
    const day = isDate(p.date) ? String(p.date) : todayStr();
    const note = ' · เบิก ' + day + ' โดย ' + who + (cs.ready ? '' : ' (เบิกก่อนงานครบ ' + cs.done + '/' + cs.total + ': ' + why + ')');
    // เบิกปกติ: ตรวจซ้ำในคำสั่งเขียนว่างานที่ผูกยังเสร็จครบ (กันงานถูกเปิดใหม่ระหว่างตรวจกับบันทึก)
    const guard = cs.ready
      ? `AND EXISTS (SELECT 1 FROM claim_links WHERE project_id = ? AND milestone_id = ?)
         AND NOT EXISTS (SELECT 1 FROM claim_links cl LEFT JOIN tasks t ON t.id = cl.task_id AND t.project_id = cl.project_id
                          WHERE cl.project_id = ? AND cl.milestone_id = ? AND COALESCE(t.status, '') <> 'Done')` : '';
    const r = await exec(env, `UPDATE milestones SET status = 'claimed', notes = TRIM(COALESCE(notes, '') || ?)
                                WHERE milestone_id = ? AND project_id = ? AND status = 'pending' ${guard}`,
      note, m.milestone_id, pid, ...(cs.ready ? [pid, m.milestone_id, pid, m.milestone_id] : []));
    if (!changes(r)) throw new Error('สถานะงวดหรืองานที่ผูกเปลี่ยนไปแล้ว โหลดหน้าใหม่');
    return { ok: true, milestone_id: m.milestone_id, status: 'claimed', early: !cs.ready };
  }
  if (m.status === 'paid') throw new Error('งวดนี้บันทึกรับเงินแล้ว');
  if (m.status !== 'claimed') throw new Error('ต้องกดเบิกงวดก่อน แล้วจึงบันทึกรับเงิน');
  const day = isDate(p.paid_date) ? String(p.paid_date) : todayStr();
  const amount = money2(p.paid_amount);
  if (!(amount > 0)) throw new Error('ต้องกรอกยอดที่รับจริงเป็นตัวเลขมากกว่า 0 (เช่น 1,500.25)');
  // ยอดงวดตามสัญญาไม่ถูกเขียนทับ · รับไม่เท่ายอดงวด (เช่น หัก ณ ที่จ่าย) ต้องระบุเหตุผล
  const diffNote = String(p.note || '').trim();
  if (Math.abs(amount - num(m.amount)) > 0.005 && !diffNote) throw new Error('ยอดรับไม่เท่ายอดงวด — ระบุเหตุผล เช่น หัก ณ ที่จ่าย');
  const eid = await nextId(env, 'CE', 5);
  const res = await env.DB.batch([
    stmt(env, `UPDATE milestones SET status = 'paid', paid_amount = ?, paid_date = ?,
                       notes = TRIM(COALESCE(notes, '') || ?)
                WHERE milestone_id = ? AND project_id = ? AND status = 'claimed'
                  AND NOT EXISTS (SELECT 1 FROM cash_entries WHERE project_id = ? AND ref_type = 'milestone' AND ref_id = ?)`,
      amount, day, diffNote ? ' · รับ ' + amount + ': ' + diffNote : '', m.milestone_id, pid, pid, m.milestone_id),
    stmt(env,
      `INSERT INTO cash_entries (entry_id, project_id, date, direction, category, amount, ref_type, ref_id, note, created_by, created_at)
       SELECT ?, ?, ?, 'in', 'claim', ?, 'milestone', ?, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM cash_entries WHERE project_id = ? AND ref_type = 'milestone' AND ref_id = ?)
          AND EXISTS (SELECT 1 FROM milestones WHERE milestone_id = ? AND project_id = ? AND status = 'paid' AND paid_date = ?)`,
      eid, pid, day, amount, m.milestone_id, 'รับเงิน ' + String(m.name || '') + (diffNote ? ' · ' + diffNote : ''), who, nowStr(),
      pid, m.milestone_id, m.milestone_id, pid, day),
  ]);
  if (!changes(res[0])) throw new Error(await whyNot(env, pid, 'milestone', String(m.milestone_id)));
  return { ok: true, milestone_id: m.milestone_id, status: 'paid', entry_id: changes(res[1]) ? eid : '' };
}

// ── คำสั่ง: รายการเงินอื่น (ค่าแรงผู้รับเหมา ค่าบริหาร ฯลฯ) ─────

const CATS = ['mat', 'sub', 'site', 'mgmt', 'claim', 'other'];
export async function addCashEntry(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const dir = p.direction === 'in' ? 'in' : p.direction === 'out' ? 'out' : '';
  if (!dir) throw new Error('ต้องระบุเงินเข้าหรือเงินออก');
  if (!isDate(p.date)) throw new Error('ต้องระบุวันที่');
  const amount = money2(p.amount);
  if (!(amount > 0)) throw new Error('ยอดเงินต้องเป็นตัวเลขมากกว่า 0');
  const cat = CATS.includes(String(p.category)) ? String(p.category) : 'other';
  const ff = String(p.ff_code || '').trim();
  const eid = await nextId(env, 'CE', 5);
  await exec(env,
    `INSERT INTO cash_entries (entry_id, project_id, date, direction, category, amount, ref_type, ref_id, note, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    eid, pid, String(p.date), dir, cat, amount, ff ? 'ff' : '', ff, String(p.note || ''), actorName(p), nowStr());
  return { ok: true, entry_id: eid };
}

export async function deleteCashEntry(env: Env, p: P): Promise<unknown> {
  const pid = requirePid(p);
  const e = await queryFirst<Row>(env, 'SELECT * FROM cash_entries WHERE entry_id = ? AND project_id = ?', String(p.entry_id || ''), pid);
  if (!e) throw new Error('ไม่พบรายการนี้');
  if (e.ref_type === 'po' || e.ref_type === 'milestone') throw new Error('รายการนี้มาจากใบสั่งซื้อ/งวด แก้ที่ต้นทางแทน');
  await exec(env, "DELETE FROM cash_entries WHERE entry_id = ? AND project_id = ? AND COALESCE(ref_type, '') NOT IN ('po', 'milestone')", e.entry_id, pid);
  return { ok: true, entry_id: e.entry_id };
}
