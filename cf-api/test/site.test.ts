// ============================================================
// site.test.ts — หน้างาน SE ชั้น 1 (2026-12-23)
// ทดสอบตรรกะบริสุทธิ์ (ไม่แตะ DB/R2):
//   1) ต้องระบุโครงการเสมอ — ห้ามตกไป bow-house เงียบๆ
//   2) แบ่ง "งานวันนี้ / เลยกำหนด" ถูก และไม่เอาหมุดมาให้ SE ติ๊ก
//   3) งานก่อนหน้าที่ยังไม่เสร็จ ต้องถูกเตือน
//   4) งานหน้างานติ๊กไม่ได้ถ้าไม่มีรูป (มติเจ้าของงาน 23 ธ.ค. 69)
//   5) กฎนิติอ่านจาก settings ไม่ฝังในโค้ด · โครงการที่ตั้ง require_login ต้องล็อกอิน
// รัน: npm test
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requirePid, splitToday, openPreds, assertTickAllowed, siteRulesOf, parseSettings, isDate } from '../src/modules/site.ts';
import { settingsRequireLogin, TOKEN_REQUIRED } from '../src/lib/authz.ts';

test('requirePid: ไม่ส่งโครงการ = error (ไม่เดาเป็น bow-house)', () => {
  assert.throws(() => requirePid({}), /project_id/);
  assert.throws(() => requirePid({ project_id: '   ' }), /project_id/);
  assert.equal(requirePid({ project_id: ' proj-x ' }), 'proj-x');
});

const T = (id: string, s: string, e: string, extra: Record<string, unknown> = {}) =>
  ({ id, plan_key: id, status: 'Not Started', start_date: s, end_date: e, kind: 'site', preds: '[]', ...extra });

test('splitToday: วันนี้ = ช่วงคลุมวันนี้ · เลยกำหนด = วันจบผ่านแล้ว · ข้ามงานเสร็จและหมุด', () => {
  const tasks = [
    T('A', '2027-01-19', '2027-01-21'),
    T('B', '2027-01-10', '2027-01-15'),                       // เลยกำหนด
    T('C', '2027-01-10', '2027-01-15', { status: 'Done' }),  // เสร็จแล้ว ไม่โชว์
    T('M', '2027-01-20', '2027-01-20', { kind: 'ms' }),      // หมุด ไม่ใช่งานลงมือ
    T('D', '2027-01-25', '2027-01-30'),                       // อนาคต
  ];
  const r = splitToday(tasks, '2027-01-20');
  assert.deepEqual(r.today.map((t) => t.id), ['A']);
  assert.deepEqual(r.late.map((t) => t.id), ['B']);
});

test('openPreds: เตือนเฉพาะงานก่อนหน้าที่ยังไม่เสร็จ', () => {
  const all = [
    T('P1', '2027-01-04', '2027-01-05', { status: 'Done' }),
    T('P2', '2027-01-06', '2027-01-18'),
    T('A1', '2027-01-19', '2027-01-20', { preds: '["P1","P2","ไม่มีจริง"]' }),
  ];
  assert.deepEqual(openPreds(all[2], all), ['P2']);
  assert.deepEqual(openPreds(T('X', '', '', { preds: 'พัง' }), all), [], 'JSON พังต้องไม่ล่ม');
});

test('assertTickAllowed: งานบังคับรูป ไม่มีรูป = ติ๊กไม่ได้', () => {
  assert.throws(() => assertTickAllowed({ photo_required: 'TRUE' }, false), /แนบรูป/);
  assert.doesNotThrow(() => assertTickAllowed({ photo_required: 'TRUE' }, true));
  assert.doesNotThrow(() => assertTickAllowed({ photo_required: '' }, false), 'งานสำนักงานไม่บังคับรูป');
});

test('siteRulesOf: อ่านกฎ/เช็กลิสต์จาก settings · ค่าว่างไม่ล่ม', () => {
  const s = parseSettings('{"site_rules":{"hours":"09:00–17:00","checks":[{"key":"trash","label":"ขนขยะ","photo":true},{"label":"ไม่มี key"}]}}');
  const r = siteRulesOf(s);
  assert.equal(r.hours, '09:00–17:00');
  assert.deepEqual(r.checks, [{ key: 'trash', label: 'ขนขยะ', photo: true }], 'รายการไม่มี key ต้องถูกทิ้ง');
  assert.deepEqual(siteRulesOf(parseSettings('ไม่ใช่ json')).checks, []);
  assert.deepEqual(siteRulesOf(parseSettings(null)).checks, []);
});

test('settingsRequireLogin: เปิดเฉพาะโครงการที่ตั้งไว้ · โครงการเดิมไม่กระทบ', () => {
  assert.equal(settingsRequireLogin('{"require_login":true}'), true);
  assert.equal(settingsRequireLogin('{"phases":[]}'), false, 'bow-house มี settings แต่ไม่มี require_login');
  assert.equal(settingsRequireLogin(null), false);
  assert.equal(settingsRequireLogin('{"require_login":"true"}'), false, 'ต้องเป็น true จริงเท่านั้น');
  assert.equal(settingsRequireLogin('พัง'), false);
});

test('คำสั่งหน้างานทุกตัวต้องล็อกอิน', () => {
  for (const a of ['site_bundle', 'site_tasks', 'site_tick_task', 'site_create_pr', 'site_receive_pr',
    'site_create_issue', 'site_close_issue', 'site_list_issues', 'site_set_check']) {
    assert.ok(TOKEN_REQUIRED.has(a), a + ' ต้องอยู่ใน TOKEN_REQUIRED');
  }
});

test('isDate', () => {
  assert.equal(isDate('2027-01-19'), true);
  assert.equal(isDate('19/01/2027'), false);
  assert.equal(isDate(''), false);
});
