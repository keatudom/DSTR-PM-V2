// ============================================================
// client_portal.test.ts — ประตูเจ้าบ้าน + หน้าเจ้าบ้าน (2026-12-22)
//
// สิ่งที่ต้องไม่พังเด็ดขาด (หน้านี้ "คนนอกบริษัท" ใช้):
//   1) เจ้าบ้านเห็นได้แค่บ้านตัวเอง — แก้ project_id ในคำขอก็ไม่มีผล
//   2) รหัสที่ถูกสร้างใหม่/ปิดแล้ว → บัตรผ่านเก่าใช้ไม่ได้ทันที
//   3) เจ้าบ้านเรียกคำสั่งเรื่องเงิน/ภายในไม่ได้ · คนไม่ล็อกอินเรียกหน้าเจ้าบ้านไม่ได้
//   4) % รายห้อง ใช้สูตรเดียวกับแดชบอร์ด
// รัน: npm test
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorize } from '../src/lib/authz.ts';
import { issueToken } from '../src/lib/auth.ts';
import {
  generateCode, normalizeCode, formatCode, parseClientSid, clientSid, hashCode, CODE_ALPHABET,
} from '../src/lib/client_access.ts';
import { buildRooms, greetingName, OTHER_ROOM, clientPhotoAdd, clientAccessCreate, clientAccessRevoke, clientPhotoRemove } from '../src/modules/client_portal.ts';

const SECRET = 'test-secret-client-portal';

// ฐานข้อมูลจำลอง: client_access มีบ้านเดียว bow-house รุ่น 3 เปิดอยู่
function fakeEnv(access: Record<string, { gen: number; active: number }>) {
  return {
    AUTH_SECRET: SECRET,
    ALLOW_ANON_READ: 'true',
    DB: {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first() {
                if (sql.includes('FROM client_access')) return access[String(args[0])] || null;
                return null;
              },
              async all() { return { results: [] }; },
            };
          },
        };
      },
    },
  } as never;
}

async function clientToken(pid: string, gen: number) {
  return issueToken({ staff_id: clientSid(pid, gen), email: '', name: 'คุณโบว์', auth_role: 'client' }, SECRET);
}

test('รหัสเข้าบ้าน: 8 ตัว ใช้เฉพาะตัวที่อ่านไม่สับสน + ไม่ซ้ำกันง่าย', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const c = generateCode();
    assert.equal(c.length, 8);
    for (const ch of c) assert.ok(CODE_ALPHABET.includes(ch), 'ตัวอักษรนอกชุด: ' + ch);
    seen.add(c);
  }
  assert.equal(seen.size, 300, 'สุ่ม 300 ครั้งต้องไม่ซ้ำ');
  assert.ok(!/[01OIL]/.test([...seen].join('')), 'ห้ามมี 0/O/1/I/L');
});

test('รหัสที่เจ้าบ้านพิมพ์มีขีด/ช่องว่าง/ตัวเล็ก ต้องเข้าได้เหมือนกัน', async () => {
  assert.equal(normalizeCode(' k7mp-2qxa '), 'K7MP2QXA');
  assert.equal(formatCode('K7MP2QXA'), 'K7MP-2QXA');
  const a = await hashCode(normalizeCode('k7mp 2qxa'), SECRET);
  const b = await hashCode('K7MP2QXA', SECRET);
  assert.equal(a, b);
  assert.notEqual(a, await hashCode('K7MP2QXA', 'other-secret'), 'คนละ secret ต้องได้ลายนิ้วมือต่างกัน');
});

test('อ่าน sid ของเจ้าบ้าน (รหัสโครงการมี - หรือ _ ได้)', () => {
  assert.deepEqual(parseClientSid('client:bow-house:3'), { pid: 'bow-house', gen: 3 });
  assert.deepEqual(parseClientSid('client:prj_mti4iqp6:1'), { pid: 'prj_mti4iqp6', gen: 1 });
  assert.equal(parseClientSid('ST001'), null);
  assert.equal(parseClientSid('client:bow-house'), null);
  assert.equal(parseClientSid('client::2'), null);
  assert.equal(parseClientSid('client:x:0'), null);
});

test('🔒 เจ้าบ้านขอดูบ้านอื่น → เซิร์ฟเวอร์ทับเป็นบ้านตัวเอง', async () => {
  const env = fakeEnv({ 'bow-house': { gen: 3, active: 1 } });
  const p: Record<string, unknown> = { auth_token: await clientToken('bow-house', 3), project_id: 'prj_other' };
  await authorize(env, 'client_get_home', p);
  assert.equal(p.project_id, 'bow-house');
});

test('🔒 สร้างรหัสใหม่แล้ว (รุ่นเปลี่ยน) → บัตรผ่านรุ่นเก่าใช้ไม่ได้', async () => {
  const env = fakeEnv({ 'bow-house': { gen: 4, active: 1 } });
  const p = { auth_token: await clientToken('bow-house', 3) };
  await assert.rejects(authorize(env, 'client_get_home', p), /ถูกยกเลิก/);
});

test('🔒 ปิดการเข้าถึงแล้ว → เข้าไม่ได้แม้รุ่นตรง', async () => {
  const env = fakeEnv({ 'bow-house': { gen: 3, active: 0 } });
  const p = { auth_token: await clientToken('bow-house', 3) };
  await assert.rejects(authorize(env, 'client_get_home', p), /ถูกยกเลิก/);
});

test('🔒 เจ้าบ้านเรียกคำสั่งเรื่องเงิน/ภายใน/คัดรูปไม่ได้', async () => {
  const env = fakeEnv({ 'bow-house': { gen: 3, active: 1 } });
  const tok = await clientToken('bow-house', 3);
  for (const a of ['client_get_payments', 'client_get_milestones', 'get_client_finance', 'getAll',
    'get_gallery', 'client_photo_add', 'client_access_create', 'updateTask', 'get_users']) {
    await assert.rejects(authorize(env, a, { auth_token: tok }), /client/, a + ' ต้องถูกปฏิเสธ');
  }
});

test('🔒 ไม่ล็อกอิน (ไม่มีบัตรผ่าน) เรียกหน้าเจ้าบ้าน/เงินเจ้าบ้านไม่ได้ แม้แอบส่ง role:client', async () => {
  const env = fakeEnv({});
  for (const a of ['client_get_home', 'client_get_payments', 'client_get_milestones', 'client_get_overview',
    'client_photo_add', 'client_access_create']) {
    await assert.rejects(authorize(env, a, { role: 'client', project_id: 'bow-house' }), /Google/, a);
  }
});

test('ประตูเจ้าบ้านเปิดเสมอ — บัตรผ่านเก่าหมดอายุค้างในเครื่องต้องไม่ขวาง', async () => {
  const env = fakeEnv({});
  const r = await authorize(env, 'client_login', { code: 'X', auth_token: 'garbage.token' });
  assert.equal(r.actor, null);
});

test('ทีมงาน: ทุกบทบาทพรีวิวได้ · คัดรูป/ออกรหัสได้เฉพาะหัวหน้า', async () => {
  const env = fakeEnv({});
  const staff = (role: string) => issueToken({ staff_id: 'ST9', email: 'a@b.c', name: 'x', auth_role: role }, SECRET);
  for (const role of ['owner', 'pm', 'foreman', 'contractor', 'hr']) {
    await authorize(env, 'client_get_home', { auth_token: await staff(role), project_id: 'bow-house' });
  }
  for (const role of ['foreman', 'contractor', 'hr', 'purchaser']) {
    await assert.rejects(authorize(env, 'client_photo_add', { auth_token: await staff(role) }), /ไม่มีสิทธิ์/, role);
    await assert.rejects(authorize(env, 'client_access_create', { auth_token: await staff(role) }), /ไม่มีสิทธิ์/, role);
  }
  await authorize(env, 'client_access_create', { auth_token: await staff('owner'), project_id: 'bow-house' });
});

// ── % รายห้อง ─────────────────────────────────────────────────
const T = (ff: string, status: string, weight: number, done_date = '') => ({ ff_code: ff, status, weight, done_date });

test('% รายห้อง: ถ่วงราคาชิ้นงาน × น้ำหนักงานย่อย (สูตรเดียวกับแดชบอร์ด)', () => {
  const rooms = buildRooms(
    [
      { code: 'F-01', area: 'ห้องนอนใหญ่', zone: 'Zone 4', price: 300 },
      { code: 'F-02', area: 'ห้องนอนใหญ่', zone: 'Zone 4', price: 100 },
      { code: 'F-03', area: 'ครัว', zone: 'Zone 1', price: 50 },
    ],
    [
      // F-01: เสร็จ w5 จาก w5+w5 = 50%
      T('F-01', 'Done', 5, '2026-12-10'), T('F-01', 'Doing', 5),
      // F-02: เสร็จหมด = 100%
      T('F-02', 'Done', 1, '2026-12-15'),
      // F-03: ยังไม่เริ่ม
      T('F-03', 'Todo', 3),
    ],
  );
  // ห้องนอนใหญ่ = 300/400×50% + 100/400×100% = 62.5 → 63
  assert.equal(rooms.length, 2);
  assert.equal(rooms[0].name, 'ครัว', 'เรียงตาม Zone (1 ก่อน 4)');
  assert.equal(rooms[0].pct, 0);
  assert.equal(rooms[0].status, 'not_started');
  const bed = rooms[1];
  assert.equal(bed.pct, 63);
  assert.equal(bed.status, 'in_progress');
  assert.equal(bed.pieces, 2);
  assert.equal(bed.last_update, '2026-12-15');
});

test('% รายห้อง: ทำไปนิดเดียวไม่โชว์ 0 · ใกล้เสร็จไม่ปัดเป็น 100', () => {
  const tiny = buildRooms([{ code: 'A', area: 'X', price: 0 }], [T('A', 'Done', 1), ...Array.from({ length: 300 }, () => T('A', 'Todo', 1))]);
  assert.equal(tiny[0].pct, 1);
  const almost = buildRooms([{ code: 'A', area: 'X', price: 0 }], [...Array.from({ length: 999 }, () => T('A', 'Done', 1)), T('A', 'Todo', 1)]);
  assert.equal(almost[0].pct, 99);
  assert.equal(almost[0].status, 'in_progress');
  const all = buildRooms([{ code: 'A', area: 'X', price: 0 }], [T('A', 'Done', 2)]);
  assert.equal(all[0].pct, 100);
  assert.equal(all[0].status, 'done');
});

test('% รายห้อง: ยังไม่ใส่ราคา → ถ่วงเท่ากัน · ไม่มี area → "พื้นที่อื่นๆ" ไว้ท้าย', () => {
  const rooms = buildRooms(
    [{ code: 'F-01', area: null, zone: 'Zone 1' }, { code: 'F-02', area: 'ห้องนั่งเล่น', zone: 'Zone 2' }, { code: 'F-03', area: 'ห้องนั่งเล่น', zone: 'Zone 2' }],
    [T('F-02', 'Done', 1), T('F-03', 'Todo', 1)],
  );
  assert.equal(rooms[rooms.length - 1].name, OTHER_ROOM);
  assert.equal(rooms[0].name, 'ห้องนั่งเล่น');
  assert.equal(rooms[0].pct, 50);
});

test('ชื่อทักเจ้าบ้าน: ตั้งเอง > ชื่อเล่นในวงเล็บ > ชื่อเต็ม', () => {
  assert.equal(greetingName('คุณอสณบรีย อิสสระเสรี (คุณโบว์)', null), 'คุณโบว์');
  assert.equal(greetingName('คุณนัชชา', ''), 'คุณนัชชา');
  assert.equal(greetingName('x (คุณโบว์)', '{"client_display_name":"คุณโบว์และครอบครัว"}'), 'คุณโบว์และครอบครัว');
  assert.equal(greetingName(null, '{bad json'), '');
});

test('🔒 คำสั่งฝั่งทีมงานต้องระบุโครงการเอง — ไม่ตกไปเป็นบ้านคุณโบว์ (Codex ข้อ 2)', async () => {
  const env = fakeEnv({});
  for (const fn of [clientPhotoAdd, clientAccessCreate, clientAccessRevoke, clientPhotoRemove]) {
    await assert.rejects(fn(env, { room: 'x', id: 'CP-1', source_ids: ['daily:1'] }), /project_id/, fn.name);
  }
});
