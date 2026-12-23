// ============================================================
// finance_read.test.ts — คำสั่ง "อ่านตัวเลขเงิน" + เลิกเดาโครงการ (2026-12-23)
//
// สิ่งที่ต้องไม่พังเด็ดขาด:
//   1) คนไม่ล็อกอิน (ALLOW_ANON_READ ยังเปิด) อ่านสัญญา/งวด/มูลค่าวัสดุไม่ได้
//   2) เห็นเงินได้เฉพาะบทบาทที่มี FINANCE · PM เห็นเฉพาะโครงการที่ถูกผูก
//   3) ต้องระบุโครงการเสมอ — ไม่มีการเดาไปเป็นโครงการใดโครงการหนึ่ง
//   4) get_contract_files: contract_id ของโครงการอื่น → ปฏิเสธ แม้ผ่านด่านสิทธิ์โครงการตัวเอง
// รัน: npm test
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorize, FINANCE_READ, TOKEN_REQUIRED } from '../src/lib/authz.ts';
import { issueToken } from '../src/lib/auth.ts';
import { pidOf } from '../src/lib/db.ts';
import { getContractFiles } from '../src/modules/photos.ts';

const SECRET = 'test-secret-finance-read';

// ฐานข้อมูลจำลอง: project_staff (ใครผูกโครงการไหน) + contracts + contract_files
function fakeEnv(opts: {
  staffProjects?: Record<string, string[]>;
  contracts?: { contract_id: string; project_id: string | null }[];
  files?: { file_id: string; contract_id: string; url: string }[];
} = {}) {
  const staffProjects = opts.staffProjects || {};
  const contracts = opts.contracts || [];
  const files = opts.files || [];
  return {
    AUTH_SECRET: SECRET,
    ALLOW_ANON_READ: 'true',
    DB: {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first() {
                if (sql.includes('FROM contracts')) {
                  const [cid, pid] = args.map(String);
                  // จำลอง projectScope แบบ exact match (โครงการทดสอบไม่ใช่โครงการ legacy)
                  return contracts.find((c) => c.contract_id === cid && c.project_id === pid) || null;
                }
                return null;
              },
              async all() {
                if (sql.includes('FROM project_staff')) {
                  return { results: (staffProjects[String(args[0])] || []).map((project_id) => ({ project_id })) };
                }
                if (sql.includes('FROM contract_files')) {
                  return { results: files.filter((f) => f.contract_id === String(args[0])) };
                }
                return { results: [] };
              },
            };
          },
        };
      },
    },
  } as never;
}

const tokenFor = (role: string, sid = 'ST-T1') =>
  issueToken({ staff_id: sid, email: 't@example.test', name: 'ทดสอบ', auth_role: role }, SECRET);

const FIN = [...FINANCE_READ];

test('ชุดคำสั่งอ่านเงินครบ 3 ตัว และอยู่ใน TOKEN_REQUIRED ทุกตัว', () => {
  assert.deepEqual(FIN.sort(), ['get_client_finance', 'get_contract_files', 'get_inventory_summary']);
  for (const a of FIN) assert.ok(TOKEN_REQUIRED.has(a), a + ' ต้องบังคับบัตรผ่าน');
});

test('🔒 ไม่ล็อกอิน: อ่านตัวเลขเงินไม่ได้ แม้ ALLOW_ANON_READ ยังเปิด และแม้ส่ง project_id/role มาเอง', async () => {
  const env = fakeEnv();
  for (const a of FIN) {
    await assert.rejects(authorize(env, a, { project_id: 'prj_a' }), /Google/, a);
    await assert.rejects(authorize(env, a, { project_id: 'prj_a', role: 'owner' }), /Google/, a + ' (แอบส่ง role)');
    await assert.rejects(authorize(env, a, {}), /Google/, a + ' (ไม่ส่งโครงการ)');
  }
});

test('🔒 บทบาทที่ไม่มี FINANCE อ่านตัวเลขเงินไม่ได้', async () => {
  const env = fakeEnv({ staffProjects: { 'ST-T1': ['prj_a'] } });
  for (const role of ['site_engineer', 'foreman', 'purchaser', 'contractor', 'hr']) {
    const tok = await tokenFor(role);
    for (const a of FIN) {
      await assert.rejects(authorize(env, a, { auth_token: tok, project_id: 'prj_a' }), /ไม่มีสิทธิ์/, role + ' → ' + a);
    }
  }
});

test('🔒 เจ้าบ้าน (client) อ่านตัวเลขเงินไม่ได้', async () => {
  const env = fakeEnv();
  const tok = await issueToken({ staff_id: 'client:prj_a:1', email: '', name: 'เจ้าบ้าน', auth_role: 'client' }, SECRET);
  for (const a of FIN) {
    await assert.rejects(authorize(env, a, { auth_token: tok, project_id: 'prj_a' }), /client|ลิงก์|ยกเลิก/, a);
  }
});

test('PM เห็นเงินเฉพาะโครงการที่ถูกผูก', async () => {
  const env = fakeEnv({ staffProjects: { 'ST-PM': ['prj_a'] } });
  const tok = await tokenFor('pm', 'ST-PM');
  for (const a of FIN) {
    await authorize(env, a, { auth_token: tok, project_id: 'prj_a' });
    await assert.rejects(authorize(env, a, { auth_token: tok, project_id: 'prj_b' }), /ไม่มีสิทธิ์ในโครงการ/, a);
  }
});

test('🔒 ต้องระบุโครงการเสมอ — ไม่งั้นด่านสิทธิ์โครงการของ PM ถูกข้าม (ทุกบทบาท รวมเจ้าของ)', async () => {
  const env = fakeEnv({ staffProjects: { 'ST-PM': ['prj_a'] } });
  for (const role of ['owner', 'creator', 'director', 'pm']) {
    const tok = await tokenFor(role, 'ST-PM');
    for (const a of FIN) {
      await assert.rejects(authorize(env, a, { auth_token: tok }), /project_id/, role + ' → ' + a);
      await assert.rejects(authorize(env, a, { auth_token: tok, project_id: '  ' }), /project_id/, role + ' → ' + a + ' (ช่องว่าง)');
    }
  }
});

test('เจ้าของ/ผู้บริหาร อ่านได้ทุกโครงการเมื่อระบุโครงการ', async () => {
  const env = fakeEnv();
  for (const role of ['owner', 'creator', 'director']) {
    const tok = await tokenFor(role);
    for (const a of FIN) await authorize(env, a, { auth_token: tok, project_id: 'prj_b' });
  }
});

test('pidOf: ไม่เดาโครงการเมื่อไม่ระบุ · ตัดช่องว่างหัวท้าย', () => {
  assert.throws(() => pidOf({}), /project_id/);
  assert.throws(() => pidOf({ project_id: '' }), /project_id/);
  assert.throws(() => pidOf({ project_id: '   ' }), /project_id/);
  assert.throws(() => pidOf({ project_id: null }), /project_id/);
  assert.equal(pidOf({ project_id: ' prj_a ' }), 'prj_a');
});

test('🔒 get_contract_files: contract_id ของโครงการอื่น → ปฏิเสธ · ของโครงการตัวเอง → ได้ไฟล์', async () => {
  const env = fakeEnv({
    contracts: [{ contract_id: 'CT-A', project_id: 'prj_a' }, { contract_id: 'CT-B', project_id: 'prj_b' }],
    files: [{ file_id: 'CF-1', contract_id: 'CT-A', url: '/media/a.pdf' }, { file_id: 'CF-2', contract_id: 'CT-B', url: '/media/b.pdf' }],
  });
  await assert.rejects(getContractFiles(env, { project_id: 'prj_a', contract_id: 'CT-B' }), /ไม่พบสัญญา/);
  await assert.rejects(getContractFiles(env, { contract_id: 'CT-A' }), /project_id/);
  const ok = await getContractFiles(env, { project_id: 'prj_a', contract_id: 'CT-A' }) as { files: { file_id: string }[] };
  assert.deepEqual(ok.files.map((f) => f.file_id), ['CF-1']);
});
