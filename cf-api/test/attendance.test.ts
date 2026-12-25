// ============================================================
// attendance.test.ts — วันเข้าหน้างาน แผน vs จริง (2026-12-25)
// ตรรกะบริสุทธิ์ ไม่แตะ DB · รัน: npm test
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workWeekOf, isWorkDay, planDaySet, weekRanges, roleKey, summarize } from '../src/modules/attendance.ts';
import { TOKEN_REQUIRED } from '../src/lib/authz.ts';

test('วันทำงาน: ตั้งตรง > กฎนิติ จ.–ศ. > ค่าตั้งต้น จ.–ส.', () => {
  assert.equal(workWeekOf({ work_week: 'mon-sun' }), 'mon-sun');
  assert.equal(workWeekOf({ site_rules: { days: 'จันทร์–ศุกร์ (เสาร์ อาทิตย์ ห้ามเข้า)' } }), 'mon-fri');
  assert.equal(workWeekOf({}), 'mon-sat');
  // 2027-01-02 = เสาร์ · 2027-01-03 = อาทิตย์ · 2027-01-04 = จันทร์
  assert.equal(isWorkDay('2027-01-02', 'mon-fri'), false);
  assert.equal(isWorkDay('2027-01-02', 'mon-sat'), true);
  assert.equal(isWorkDay('2027-01-03', 'mon-sat'), false);
  assert.equal(isWorkDay('2027-01-04', 'mon-fri'), true);
});

test('แผน: รวมช่วงทับกันไม่นับซ้ำ · ตัดวันหยุด', () => {
  const s = planDaySet([{ s: '2027-01-04', e: '2027-01-08' }, { s: '2027-01-06', e: '2027-01-11' }], 'mon-fri');
  // 4–8 (5 วัน) + 11 (จันทร์) = 6 วัน · 9–10 เสาร์อาทิตย์ไม่นับ
  assert.equal(s.size, 6);
  assert.ok(!s.has('2027-01-09'));
});

test('แผนรายสัปดาห์ (ff_plans): สัปดาห์ 1 = 7 วันแรกนับจากวันเริ่ม', () => {
  const r = weekRanges('2026-04-09', [{ start_week: 1, end_week: 2 }]);
  assert.deepEqual(r, [{ s: '2026-04-09', e: '2026-04-22' }]);
  assert.deepEqual(weekRanges('', [{ start_week: 1, end_week: 2 }]), []);
});

test('บทบาท: รวมชื่อเรียกต่างแหล่งเป็นคีย์เดียว', () => {
  assert.equal(roleKey('PM'), 'pm');
  assert.equal(roleKey('site_engineer'), 'site_engineer');
  assert.equal(roleKey('วิศวกรหน้างาน'), 'site_engineer');
  assert.equal(roleKey('Foreman'), 'foreman');
  assert.equal(roleKey(''), 'other');
});

test('สรุป: นับจากบันทึกจริงเท่านั้น · คนที่ผูกโครงการแต่ไม่เคยเช็คอิน = 0 วัน', () => {
  const plan = planDaySet([{ s: '2027-01-04', e: '2027-01-15' }], 'mon-fri'); // 10 วัน
  const r = summarize({
    today: '2027-01-08', plan,
    assigned: [{ staff_id: 'ST01', name: 'PM A', role: 'pm' }, { staff_id: 'ST02', name: 'FM B', role: 'foreman' }],
    checkins: [
      { staff_id: 'ST02', staff_name: 'FM B', role: 'foreman', date: '2027-01-04', location_type: 'onsite' },
      { staff_id: 'ST02', staff_name: 'FM B', role: 'foreman', date: '2027-01-04', location_type: 'onsite' }, // วันเดียวกันสองครั้ง = 1 วัน
      { staff_id: 'ST02', staff_name: 'FM B', role: 'foreman', date: '2027-01-05', location_type: 'offsite' },
      { staff_id: 'ST02', staff_name: 'FM B', role: 'foreman', date: '2027-01-06', location_type: 'offsite' },
      { staff_id: 'ST02', staff_name: 'FM B', role: 'foreman', date: '2027-01-06', location_type: 'onsite' }, // มีทั้งนอก+ใน = ในไซต์
      { staff_id: 'ST02', staff_name: 'FM B', role: 'foreman', date: '2027-01-20', location_type: 'onsite' }, // อนาคต ไม่นับ
      { staff_id: '', staff_name: 'SE C', role: 'site_engineer', date: '2027-01-07', location_type: 'onsite' },
    ],
    teamLogs: [
      { date: '2027-01-04', team_id: 'T1', team_name: 'ทีมไม้', worker_count: 5, action: 'in' },
      { date: '2027-01-05', team_id: 'T1', team_name: 'ทีมไม้', worker_count: 4, action: 'in' },
      { date: '2027-01-05', team_id: 'T2', team_name: 'ทีมสี', worker_count: null, action: 'in' },
      { date: '2027-01-06', team_id: 'T1', team_name: 'ทีมไม้', worker_count: 6, action: 'in' },
      { date: '2027-01-07', team_id: 'T1', team_name: 'ทีมไม้', worker_count: 3, action: 'in' },
      { date: '2027-01-07', team_id: 'T1', team_name: 'ทีมไม้', worker_count: 3, action: 'out' }, // แตะซ้ำ = ยกเลิก → วันนี้ไม่นับ
    ],
  });
  assert.equal(r.plan_days_total, 10);
  assert.equal(r.plan_days_to_date, 5);
  const fm = r.people.find((x) => x.name === 'FM B')!;
  assert.equal(fm.days_onsite, 2);
  assert.equal(fm.days_offsite, 1);
  const pm = r.people.find((x) => x.name === 'PM A')!;
  assert.equal(pm.days_onsite, 0);
  const roles = Object.fromEntries(r.roles.map((x) => [x.role, x]));
  assert.equal(roles.pm.person_days, 0);
  assert.equal(roles.foreman.days_any, 2);
  assert.equal(roles.site_engineer.people, 1);
  assert.equal(r.crew.days_any, 3);
  assert.equal(r.crew.man_days, 15);       // 5 + 4 + 6 · ทีมสีไม่ได้ใส่จำนวน → ไม่เดา
  assert.equal(r.crew.days_no_count, 1);
  assert.equal(r.crew.teams[0].name, 'ทีมไม้');
});

test('สิทธิ์: สรุปวันเข้าหน้างานมีชื่อพนักงาน ต้องล็อกอินเสมอ', () => {
  assert.ok(TOKEN_REQUIRED.has('get_site_attendance'));
});
