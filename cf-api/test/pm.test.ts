// ============================================================
// pm.test.ts — หน้า PM ชั้น 2–3 (2026-12-23)
// ทดสอบตรรกะบริสุทธิ์ (ไม่แตะ DB):
//   1) งวดเบิกได้ = งานที่ผูกเสร็จครบ และงวดยังไม่เบิก
//   2) ของมาไม่ทัน: ยังไม่สั่ง เทียบวันสุดท้ายที่ต้องสั่ง · สั่งแล้ว เทียบวันของถึง
//   3) สรุปเงินสด: ต่ำสุด/วันที่/ปลายทาง/วันติดลบ · เงินสดจริงสะสม
//   4) ต้นทุนจริงรายรหัส: ใบสั่งซื้อจ่ายแล้วปันตามรหัสในใบขอซื้อ
//   5) สิทธิ์: ทุกคำสั่ง pm_* ต้องล็อกอิน · ตัวเลขเงินต้องเป็น FINANCE · SE/โฟร์แมน/จัดซื้อ ไม่มี FINANCE
// รัน: npm test
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimState, prRisk, schemeSummary, actualSeries, actualByCode, parseCodes, addDays, daysBetween, money2 } from '../src/modules/pm.ts';
import { TOKEN_REQUIRED, actionCap, roleHasCap } from '../src/lib/authz.ts';

test('addDays / daysBetween ข้ามเดือนและปี', () => {
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(daysBetween('2027-02-27', '2027-03-02'), 3);
  assert.equal(addDays('2027-01-10', -10), '2026-12-31');
});

test('claimState: เบิกได้เมื่องานที่ผูกเสร็จครบ และงวดยังเป็น pending', () => {
  const tasks = new Map([
    ['T1', { id: 'T1', name: 'ก', status: 'Done' }],
    ['T2', { id: 'T2', name: 'ข', status: 'In Progress', end_date: '2027-02-01' }],
  ]);
  const links = [
    { milestone_id: 'M1', task_id: 'T1' },
    { milestone_id: 'M2', task_id: 'T1' }, { milestone_id: 'M2', task_id: 'T2' },
  ];
  assert.equal(claimState({ milestone_id: 'M1', status: 'pending' }, links, tasks).ready, true);
  const m2 = claimState({ milestone_id: 'M2', status: 'pending' }, links, tasks);
  assert.equal(m2.ready, false);
  assert.equal(m2.done, 1);
  assert.equal(m2.total, 2);
  assert.deepEqual(m2.waiting.map((w) => w.id), ['T2']);
  // เบิกไปแล้ว ไม่นับว่า "พร้อมเบิก" ซ้ำ
  assert.equal(claimState({ milestone_id: 'M1', status: 'claimed' }, links, tasks).ready, false);
  // งวดที่ไม่ได้ผูกงานเลย ห้ามขึ้นว่าเบิกได้
  assert.equal(claimState({ milestone_id: 'M9', status: 'pending' }, links, tasks).ready, false);
});

test('prRisk: ยังไม่สั่ง — เลยวันสุดท้ายที่ต้องสั่ง = late · ภายใน 7 วัน = soon', () => {
  const pr = { status: 'planned', need_date: '2027-02-20', lead_plan: 30, lead_said: 15 };
  // วันสุดท้ายที่ต้องสั่ง = 20 ก.พ. − 30 = 21 ม.ค.
  assert.equal(prRisk(pr, '', '2027-01-01').level, 'ok');
  assert.equal(prRisk(pr, '', '2027-01-01').order_by, '2027-01-21');
  assert.equal(prRisk(pr, '', '2027-01-16').level, 'soon');
  assert.equal(prRisk(pr, '', '2027-01-22').level, 'late');
  // ไม่มี lead_plan ใช้ lead_said
  assert.equal(prRisk({ status: 'planned', need_date: '2027-02-20', lead_said: 10 }, '', '2027-02-01').order_by, '2027-02-10');
});

test('prRisk: สั่งแล้ว — ของถึง (วันสั่ง+ระยะรอ) เกินวันต้องใช้ = late · รับแล้ว = done', () => {
  const pr = { status: 'ordered', need_date: '2027-02-20', lead_plan: 30 };
  assert.equal(prRisk(pr, '2027-01-10', '2027-01-15').level, 'ok');
  const r = prRisk(pr, '2027-01-25', '2027-01-26');
  assert.equal(r.level, 'late');
  assert.equal(r.eta, '2027-02-24');
  assert.equal(prRisk({ ...pr, status: 'received' }, '2027-01-25', '2027-03-01').level, 'done');
  assert.equal(prRisk({ status: 'planned', need_date: '' }, '', '2027-01-01').level, 'ok');
});

test('schemeSummary: เงินสดต่ำสุด + วันที่ + ปลายทาง + จำนวนวันติดลบ', () => {
  const s = schemeSummary([
    { date: '2027-01-01', balance: 100 }, { date: '2027-01-02', balance: -50 },
    { date: '2027-01-03', balance: -80 }, { date: '2027-01-04', balance: 30 },
  ]);
  assert.deepEqual(s, { min: -80, min_date: '2027-01-03', end: 30, neg_days: 2 });
  assert.deepEqual(schemeSummary([]), { min: 0, min_date: '', end: 0, neg_days: 0 });
});

test('actualSeries: รวมรายวันแล้วสะสม เรียงตามวันที่', () => {
  const s = actualSeries([
    { date: '2027-01-05', direction: 'out', amount: 30 },
    { date: '2027-01-02', direction: 'in', amount: 100 },
    { date: '2027-01-05', direction: 'out', amount: 20 },
  ]);
  assert.deepEqual(s, [{ date: '2027-01-02', balance: 100 }, { date: '2027-01-05', balance: 50 }]);
});

test('actualByCode: รายการผูกรหัสตรง + ใบสั่งซื้อจ่ายแล้วปันตามสัดส่วนประเมินของใบขอซื้อ', () => {
  const out = actualByCode(
    [
      { direction: 'out', amount: 40, ref_type: 'ff', ref_id: 'A', category: 'sub' },
      { direction: 'in', amount: 999, ref_type: 'ff', ref_id: 'A', category: 'claim' }, // เงินเข้าไม่ใช่ต้นทุน
      { direction: 'out', amount: 5, ref_type: 'po', ref_id: 'PO1', category: 'mat' },  // นับผ่านใบสั่งซื้อแทน ไม่ซ้ำ
    ],
    [{ po_id: 'PO1', amount: 300 }],
    new Map([['PO1', [{ codes: ['A'], est_cost: 100 }, { codes: ['B', 'C'], est_cost: 200 }]]]),
  );
  assert.deepEqual(out.get('A'), { mat: 100, other: 40 });
  assert.deepEqual(out.get('B'), { mat: 100, other: 0 });
  assert.deepEqual(out.get('C'), { mat: 100, other: 0 });
  const total = [...out.values()].reduce((s, v) => s + v.mat + v.other, 0);
  assert.equal(total, 340);
});

test('parseCodes: รับทั้ง JSON และ array · ของเสียคืนว่าง', () => {
  assert.deepEqual(parseCodes('["BF-01","PR-01"]'), ['BF-01', 'PR-01']);
  assert.deepEqual(parseCodes(['X']), ['X']);
  assert.deepEqual(parseCodes('ไม่ใช่ json'), []);
  assert.deepEqual(parseCodes(null), []);
});

test('สิทธิ์: คำสั่ง pm_* ต้องล็อกอินทุกตัว · เงิน = FINANCE · หน้างานไม่มีสิทธิ์เงิน', () => {
  const all = ['pm_bundle', 'pm_approve_pr', 'pm_cancel_pr', 'pm_create_po', 'pm_cancel_po', 'pm_set_po_paid',
    'pm_set_milestone', 'pm_add_cash_entry', 'pm_delete_cash_entry'];
  for (const a of all) {
    assert.ok(TOKEN_REQUIRED.has(a), a + ' ต้องอยู่ใน TOKEN_REQUIRED');
    assert.ok(actionCap(a), a + ' ต้องผูกสิทธิ์');
  }
  for (const a of ['pm_bundle', 'pm_create_po', 'pm_set_po_paid', 'pm_set_milestone', 'pm_add_cash_entry']) {
    assert.equal(actionCap(a), 'FINANCE', a);
  }
  for (const r of ['site_engineer', 'foreman', 'purchaser', 'contractor', 'client', 'hr']) {
    assert.equal(roleHasCap(r, 'FINANCE'), false, r + ' ต้องไม่เห็นเงิน');
  }
  for (const r of ['pm', 'director', 'owner']) assert.equal(roleHasCap(r, 'FINANCE'), true, r);
  // หน้า SE ยังเป็น READ/OPS/PROCURE — ไม่ใช่ FINANCE
  assert.notEqual(actionCap('site_bundle'), 'FINANCE');
});

test('prRisk: สั่งแล้วแต่เลยวันต้องใช้และยังไม่รับของ = late · เลยวันที่ร้านควรส่ง = chase (ตามร้าน)', () => {
  const pr = { status: 'ordered', need_date: '2027-02-20', lead_plan: 10 };
  assert.equal(prRisk(pr, '2027-01-10', '2027-01-15').level, 'ok');    // ร้านควรส่ง 20 ม.ค.
  assert.equal(prRisk(pr, '2027-01-10', '2027-01-25').level, 'chase'); // เลยวันส่ง ยังไม่ถึงวันใช้ = ตามร้าน
  assert.equal(prRisk(pr, '2027-01-10', '2027-02-21').level, 'late');  // เลยวันต้องใช้
});

test('actualByCode: รายจ่ายไม่ผูกรหัสเข้าแถว (ไม่ระบุรหัส) · เงินจากใบสั่งซื้อไม่นับซ้ำ', () => {
  const out = actualByCode(
    [
      { direction: 'out', amount: 70, ref_type: '', ref_id: '', category: 'sub' },
      { direction: 'out', amount: 5, ref_type: 'po', ref_id: 'PO1', category: 'mat' },
    ],
    [], new Map(),
  );
  assert.deepEqual(out.get('(ไม่ระบุรหัส)'), { mat: 0, other: 70 });
  assert.equal(out.size, 1);
});

test('money2: รับเฉพาะรูปแบบเงินที่ถูกต้อง', () => {
  assert.equal(money2('1,500.25'), 1500.25);
  assert.equal(money2('1500'), 1500);
  assert.equal(money2(97.5), 97.5);
  assert.equal(money2(1200000000.12), 1200000000.12);
  for (const bad of ['', 'abc', '1,50', '1.005', '1e307', '-5', '12,34,567', ' ', 1.005, -5, Infinity, 1e12, 1e-9, ['1', '000'], null, {}]) assert.ok(Number.isNaN(money2(bad)), String(bad));
});

test('actualByCode: ปันใบสั่งซื้อเป็นสตางค์ ผลรวมตรงยอดใบเสมอ', () => {
  const out = actualByCode([], [{ po_id: 'P', amount: 100 }],
    new Map([['P', [{ codes: ['A', 'B', 'C'], est_cost: 0 }]]]));
  const tot = [...out.values()].reduce((s, v) => s + v.mat, 0);
  assert.equal(Math.round(tot * 100), 10000);
});

test('actualByCode: ใบสั่งซื้อจ่ายแล้วที่ไม่มีใบขอซื้อผูก → ลงแถว (ไม่ระบุรหัส) ไม่หาย', () => {
  const out = actualByCode([], [{ po_id: 'X', amount: 250 }], new Map());
  assert.deepEqual(out.get('(ไม่ระบุรหัส)'), { mat: 250, other: 0 });
});
