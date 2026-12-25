// ============================================================
// authz.ts — บังคับสิทธิ์ที่ server (port _authorize_ + permission matrix จาก auth.gs)
// ★ port ตรรกะเดิมเป๊ะ — ไม่ออกแบบ RBAC ใหม่ในรอบนี้ (BLUEPRINT §7)
//
// ต่างจากเดิม: Workers ไม่มี global actor ต่อ request → authorize() คืน actor (payload)
// ให้ router ส่งต่อ handler (แทน _setCurrentActor_)
// ============================================================
import type { Env } from './env.ts';
import { verifyToken, type TokenPayload } from './auth.ts';
import { parseClientSid, clientGenValid } from './client_access.ts';

// action ที่เปิดตลอด (health-check / login) แม้ปิด anonymous read แล้ว
export const ALWAYS_OPEN = new Set<string>(['ping', 'login', 'login_google', 'get_me',
  // ประตูเจ้าบ้าน (2026-12-22): แลกรหัสเข้าบ้านเป็นบัตรผ่าน — ต้องเปิดเพราะยังไม่มีบัตรผ่านตอนเรียก
  'client_login',
]);

// ── 🔒 action ที่ "ต้องมีบัตรผ่านเสมอ" แม้ ALLOW_ANON_READ จะยังเปิดอยู่ ──
//
// ⚠️ ที่มา (ตรวจเจอ 2026-09-03): ตอนนี้ ALLOW_ANON_READ='true' ทำให้ "ไม่มี token = ผ่านทุก action"
//    ไม่ใช่แค่ action อ่าน — ใครก็ตามที่รู้ URL ของ Worker เรียกได้หมดโดยไม่ต้องล็อกอิน
//    (ทดสอบจริงแล้ว: get_users คืนรายชื่อพนักงานพร้อมอีเมลครบ · get_attendance_all คืนเวลาเข้างาน)
//    → แปลว่าตาราง "บทบาท × สิทธิ์" ด้านล่างมีผลเฉพาะคนที่ล็อกอินด้วย Google (มี token) เท่านั้น
//
//    ปิด ALLOW_ANON_READ ทั้งหมดเลยยังทำไม่ได้ทันที เพราะการล็อกอินด้วย "รหัสผ่านรวม" (Auth.login)
//    ไม่ได้ออก token ให้ → ปิดปุ๊บคนกลุ่มนั้นเขียนอะไรไม่ได้เลยกลางคัน
//
//    ระหว่างรอเจ้าของงานเคาะวันตัดยอดให้ทุกคนใช้ Google login: ปิดเฉพาะ action ที่
//    "อันตราย + งานประจำวันไม่ได้ใช้" ก่อน — กันความเสียหายหนักโดยไม่ล็อกใครออกจากงาน
export const TOKEN_REQUIRED = new Set<string>([
  // ข้อมูลส่วนบุคคล / บัญชีผู้ใช้
  'get_users', 'upsert_user', 'set_user_role',
  'create_staff', 'update_staff', 'get_all_staff', 'set_id_card',
  'assign_project_staff', 'unassign_project_staff',
  'get_attendance_all', 'update_checkin', 'delete_checkin',
  'get_site_attendance',   // 2026-12-25 สรุปวันเข้าหน้างานรายคน — มีชื่อพนักงาน ต้องล็อกอิน
  // ลบถาวร / ย้อนกลับไม่ได้
  'delete_project', 'tour_purge', 'migrate_drive_photos',
  'delete_ff', 'delete_team', 'delete_daily', 'delete_material',
  // เรื่องเงิน
  'create_contract', 'update_contract', 'create_milestone', 'update_milestone',
  'updatePayment', 'create_payment', 'update_payment_info',
  'upload_payment_slip', 'delete_payment_slip',
  'upload_contract_file', 'delete_contract_file',
  //   🔒 2026-12-23: คำสั่ง "อ่าน" ที่คืนตัวเลขเงินจริง — เดิมอยู่ READ และเปิดให้คนไม่ล็อกอินเรียกได้
  //      (ALLOW_ANON_READ ยังเปิด → ใครรู้ที่อยู่ Worker ก็อ่านมูลค่าสัญญา/งวด/ยอดรับจ่ายได้)
  //      → ย้ายไป FINANCE + ต้องมีบัตรผ่าน + ต้องระบุโครงการ (ดู FINANCE_READ ด้านล่าง)
  //      ผลข้างเคียงที่ตั้งใจ: คนล็อกอินด้วยรหัสผ่านรวม/บทบาทที่ไม่มี FINANCE จะเห็นแท็บการเงิน
  //      และการ์ดมูลค่าวัสดุในแดชบอร์ดเป็นข้อความ "ต้องเข้าสู่ระบบ" แทนตัวเลข (มติ "เงินเห็นเฉพาะ FINANCE")
  'get_client_finance', 'get_contract_files', 'get_inventory_summary',
  // ยิงข้อความเข้ากลุ่ม LINE ของบริษัท
  '_run_line_digest', '_run_ops_digest', '_run_weekly_digest',
  // เสียเงินค่า AI ทุกครั้งที่กด
  'generate_content',
  // 🏠 หน้าเจ้าบ้าน (2026-12-22) — เดิมเรียกได้โดยไม่ล็อกอิน แค่ส่ง role:'client' มาเอง
  //    (client_get_payments = ตัวเลขเงินของบ้าน) → ตอนนี้ต้องมีบัตรผ่าน (เจ้าบ้าน หรือ พนักงาน Google) เท่านั้น
  'client_get_overview', 'client_get_photos', 'client_get_milestones', 'client_get_payments',
  'client_get_home',
  'client_photo_add', 'client_photo_update', 'client_photo_remove',
  'client_access_get', 'client_access_create', 'client_access_revoke',
  // 🦺 หน้างาน SE ชั้น 1 (2026-12-23) — ของใหม่ทั้งชุด เริ่มด้วยล็อกอิน Google เลย ไม่สร้างหนี้ใหม่
  ...SITE_ACTIONS_LIST(),
  // 📊 หน้า PM ชั้น 2–3 (2026-12-23) — มีตัวเลขเงินทั้งชุด ต้องล็อกอินเสมอ
  ...PM_ACTIONS_LIST(),
]);

function PM_ACTIONS_LIST(): string[] {
  return ['pm_bundle', 'pm_approve_pr', 'pm_cancel_pr', 'pm_create_po', 'pm_cancel_po', 'pm_set_po_paid',
    'pm_set_milestone', 'pm_add_cash_entry', 'pm_delete_cash_entry'];
}

function SITE_ACTIONS_LIST(): string[] {
  return ['site_bundle', 'site_tasks', 'site_tick_task', 'site_create_pr', 'site_receive_pr',
    'site_create_issue', 'site_close_issue', 'site_list_issues', 'site_set_check'];
}

// ── 🔒 โครงการที่ตั้ง settings.require_login = true (เริ่มใช้ 2026-12-23) ──
// ทุกคำสั่งที่ระบุ project_id ของโครงการนั้น ต้องมีบัตรผ่าน — แม้ ALLOW_ANON_READ ยังเปิดอยู่
// ⚠️ เปิดเป็นรายโครงการ (opt-in) — บ้านคุณโบว์และโครงการเดิมไม่มีค่านี้ จึงทำงานเหมือนเดิมเป๊ะ
const loginProjectCache = new Map<string, { v: boolean; t: number }>();
export function settingsRequireLogin(raw: unknown): boolean {
  if (!raw) return false;
  try {
    const s = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return !!(s && (s as Record<string, unknown>).require_login === true);
  } catch {
    return false;
  }
}
async function projectRequiresLogin(env: Env, pid: string): Promise<boolean> {
  if (!pid) return false; // ทุกโครงการอ่านค่าจาก projects.settings (ไม่ฝังรหัสโครงการในโค้ด)
  const hit = loginProjectCache.get(pid);
  if (hit && Date.now() - hit.t < 60_000) return hit.v;
  let v = false;
  try {
    const row = await env.DB.prepare('SELECT settings FROM projects WHERE project_id = ?').bind(pid).first<{ settings: string }>();
    v = settingsRequireLogin(row?.settings);
  } catch {
    v = false;
  }
  loginProjectCache.set(pid, { v, t: Date.now() });
  return v;
}

// client เรียกได้เฉพาะ whitelist (Code.js:242)
// ⚠️ 2026-12-22: เหลือแค่หน้าเจ้าบ้านใหม่ — ตัด client_get_milestones/payments (ตัวเลขเงิน) ออก
//    ตามมติ "เจ้าบ้านไม่เห็นเงินอะไรเลย" (2026-07-18) · overview/photos เดิมก็ไม่ได้ใช้แล้ว
export const CLIENT_ALLOWED_ACTIONS = new Set<string>([
  'client_get_home',
  'client_login',
  'ping',
  'login',
]);

// capability tiers × roles (auth.gs:191 _ROLE_CAPS_)
type Caps = Record<string, 1>;
const ROLE_CAPS: Record<string, Caps> = {
  // ── TOUR = "เก็บภาพทัวร์ 360 ได้" (เจ้าของงานเคาะ 2026-09-03) ──
  //   แยกออกจาก OPS เพราะ "ใครก็ตามที่ไปหน้างานควรถ่ายทัวร์ได้" (รวม HR/จัดซื้อ/ผู้รับเหมา)
  //   แต่ไม่ควรได้สิทธิ์ OPS เต็ม (ติ๊กงาน/เบิกวัสดุ/เขียนรายงานประจำวัน) ไปด้วย
  //   การ "ลบ" ของในทัวร์ใช้ TOUR + ตรวจความเป็นเจ้าของอีกชั้น (ดู assertTourOwner ใน tour.ts)
  creator: { READ: 1, OPS: 1, PROCURE: 1, MANAGE: 1, FINANCE: 1, PRICING: 1, ADMIN: 1, SITECFG: 1, ATTEND: 1, TOUR: 1 },
  owner: { READ: 1, OPS: 1, PROCURE: 1, MANAGE: 1, FINANCE: 1, PRICING: 1, ADMIN: 1, SITECFG: 1, ATTEND: 1, TOUR: 1 },
  director: { READ: 1, OPS: 1, PROCURE: 1, MANAGE: 1, FINANCE: 1, SITECFG: 1, ATTEND: 1, TOUR: 1 },
  pm: { READ: 1, OPS: 1, PROCURE: 1, MANAGE: 1, FINANCE: 1, SITECFG: 1, ATTEND: 1, TOUR: 1 },
  // ⚠️ 2026-09-03: เดิม hr มีแค่ ATTEND → อ่าน get_projects/get_all_staff ไม่ได้เลย
  //    หน้าใบลงเวลาจึงโหลดรายชื่อโครงการ/พนักงานไม่ขึ้น (ชลธิชาใช้งานไม่ได้)
  hr: { READ: 1, ATTEND: 1, TOUR: 1 },
  site_engineer: { READ: 1, OPS: 1, PROCURE: 1, SITECFG: 1, TOUR: 1 },
  foreman: { READ: 1, OPS: 1, PROCURE: 1, TOUR: 1 },
  purchaser: { READ: 1, PROCURE: 1, TOUR: 1 },
  contractor: { READ: 1, TOUR: 1 },
  client: {},
};

// action → capability (auth.gs:205 _ACTION_CAP_)
const ACTION_CAP: Record<string, string> = {};
function addCap(cap: string, list: string[]) {
  for (const a of list) ACTION_CAP[a] = cap;
}
addCap('READ', [
  'ping', 'getAll', 'get_ff_list', 'get_tasks', 'get_contractors',
  'get_teams_bundle', 'get_teams', 'get_suppliers', 'get_materials',
  'get_material', 'get_transactions', 'get_boq', 'check_boq_status',
  'get_ai_alerts', 'get_daily_reports', 'get_daily_report', 'ai_summary',
  'get_photos', 'get_material_photos', 'get_task_photos',
  'get_transaction_photos', 'get_activity_feed', 'get_material_transactions',
  'get_saved_summary', 'get_today_stats', 'get_daily_bundle',
  'get_all_staff', 'get_project_staff', 'get_project_teams', 'get_projects',
  'get_eval_config', 'get_evals', 'get_eval_summary',
  'suggest_task_from_log', 'parse_activity_text', 'parse_material_log',
  'scan_bill', 'detect_unknowns', 'login', 'login_google', 'get_me',
  'check_stock_for_items', 'get_notifications', 'get_gallery',
  // ท่อคอนเทนต์: อ่านคิว/วัตถุดิบ/คู่มือเสียงแบรนด์ = ใครในทีมก็ดูได้
  'get_content_candidates', 'list_content', 'get_brand_voice', 'content_stats',
  // เดินดูหน้างาน 360: ดูทัวร์ = ทุกคนในโครงการ (เฟส 1 ยังไม่เปิดฝั่งเจ้าบ้าน)
  'tour_get_config', 'tour_get_version', 'tour_get_trash',
]);
addCap('OPS', [
  'updateTask', 'team_checkin', 'withdraw_material', 'create_daily',
  'auto_detect_daily', 'generate_daily_summary', 'generate_daily_summary_v2',
  'add_quick_log', 'add_photo', 'upload_photo', 'delete_photo',
  'delete_task_photo', 'add_activity_log', 'untick_task_from_log',
  'save_ai_summary', 'confirm_task_tick', 'upload_log_photo',
  'delete_activity_log',
  // เคาะ/แก้/รีคอนเทนต์ = งานประจำสัปดาห์ของคนเข้าเวร
  'update_content', 'reroll_content',
]);

// ── 🧭 เดินดูหน้างาน 360 ────────────────────────────────────
// เจ้าของงานเคาะ 2026-09-03: "ใครไปหน้างานก็ถ่ายได้ · ลบได้เฉพาะของตัวเองที่สแกนมา
//   ไม่ใช่ไปลบของคนอื่น" → ใช้สิทธิ์ TOUR (กว้าง) + ตรวจความเป็นเจ้าของในตัวโมดูล (แคบ)
//
// ⚠️ action กลุ่ม "ลบ/กู้คืน" อยู่ตรงนี้ได้ เพราะ tour.ts จะเช็คต่ออีกชั้นว่า
//    ผู้เรียกเป็นเจ้าของชิ้นนั้นจริงไหม (assertTourOwner) — หัวหน้า (SITECFG) ข้ามการเช็คนี้
addCap('TOUR', [
  // ถ่าย/อัป/ปักหมุด
  'tour_upload_shot', 'tour_update_shot', 'tour_delete_shot',
  'tour_save_pin', 'tour_delete_pin', 'tour_resolve_pin',
  // วางผัง/จุด/ลูกศร — คนที่ถือมือถือเดินสแกนจริงคือคนหน้างาน
  'tour_save_plan', 'tour_save_point', 'tour_save_link',
  // เริ่มรอบสแกน (หน้าเว็บเรียกก่อนอัปภาพใบแรกเสมอ)
  'tour_create_version', 'tour_update_version',
  // ลบ/กู้คืน — ผ่านด่านนี้แล้วยังต้องเป็นเจ้าของชิ้นนั้นด้วย
  'tour_delete_point', 'tour_restore_point',
  'tour_delete_plan', 'tour_delete_link',
  'tour_delete_version', 'tour_restore_version',
  'tour_purge',
]);
// 🦺 หน้างาน SE ชั้น 1 — ดู = READ · ติ๊ก/ปัญหา/เช็กลิสต์ = OPS · ขอของ/รับของ = PROCURE
addCap('READ', ['site_bundle', 'site_tasks', 'site_list_issues']);
addCap('OPS', ['site_tick_task', 'site_create_issue', 'site_close_issue', 'site_set_check']);
addCap('PROCURE', ['site_create_pr', 'site_receive_pr']);
// 📊 หน้า PM ชั้น 2–3 — ภาพรวม/ใบสั่งซื้อ/งวด/เงินสด มีตัวเลขเงิน = FINANCE · อนุมัติ/ยกเลิกใบขอซื้อ = MANAGE
addCap('FINANCE', ['pm_bundle', 'pm_create_po', 'pm_cancel_po', 'pm_set_po_paid',
  'pm_set_milestone', 'pm_add_cash_entry', 'pm_delete_cash_entry']);
addCap('MANAGE', ['pm_approve_pr', 'pm_cancel_pr']);
// 2026-12-25 สรุปวันเข้าหน้างาน แผน vs จริง — ภาพรวมผู้จัดการ (ผูกโครงการ · PM/เจ้าของ/ผู้บริหาร)
addCap('MANAGE', ['get_site_attendance']);
addCap('PROCURE', [
  'create_material', 'update_material', 'deactivate_material',
  'delete_material', 'update_material_prices', 'receive_material',
  'count_material', 'confirm_material_log', 'confirm_bill_items',
]);
addCap('MANAGE', [
  'create_ff', 'create_ff_batch', 'update_ff', 'delete_ff', 'clone_project',
  'create_boq', 'create_team', 'update_team',
  'create_supplier', 'create_contractor', 'create_risk', 'update_risk',
  'delete_risk', 'clone_risks', 'create_eval', 'update_eval', 'delete_eval',
  'delete_daily', 'delete_team', 'assign_project_team', 'unassign_project_team',
  // generate_content = เสียเงินค่า AI ทุกครั้งที่กด → จำกัดระดับหัวหน้าขึ้นไป
  // set_photo_consent = เรื่องสิทธิ์ใช้ภาพลูกค้า (กฎหมาย) ไม่ใช่คนหน้างานติ๊กเอง
  'generate_content', 'set_photo_consent',
]);
addCap('FINANCE', [
  'updatePayment', 'create_contract', 'update_contract', 'create_milestone',
  'update_milestone', 'upload_payment_slip', 'delete_payment_slip',
  'upload_contract_file', 'delete_contract_file',
]);
addCap('PRICING', ['create_project']);
addCap('SITECFG', [
  'set_site_location',
  // 🧭 ทัวร์ 360: เหลือแค่ "ประกาศใช้เวอร์ชัน" ที่ยังเป็นสิทธิ์หัวหน้า
  //    เพราะเป็นการตัดสินว่าเวอร์ชันไหนคือตัวจริงที่คนอื่น (และเจ้าบ้าน) จะเห็น
  //    ที่เหลือย้ายไป TOUR + ตรวจความเป็นเจ้าของแทน
  'tour_publish_version',
]);
addCap('ATTEND', ['get_attendance_all', 'update_checkin', 'set_id_card',
  'delete_checkin',        // ลบบันทึกเวลา = แตะหลักฐานการจ่ายค่าแรง ต้องระดับ HR/แอดมิน
]);

// ── 🔒 2026-09-03: เก็บกวาด action ที่ยังไม่เคยกำหนดสิทธิ์ (31 ตัว) ──
// ก่อนหน้านี้ action ที่ไม่อยู่ในตารางจะ "ผ่านหมด" (ดูโค้ด authorize: ไม่มี cap = อนุญาต+เตือน)
// ตั้งใจไว้เป็นทางผ่านช่วงย้ายระบบ แต่ลืมเก็บกวาด → โมดูล QC / เช็คอิน / งวดเงิน
// และ action ใหม่ที่เพิ่งเพิ่ม (update_project, delete_project, save_ff_plan)
// เปิดโล่งให้ทุกบทบาทเรียกได้หมด รวมถึงบทบาทที่ควรอ่านได้อย่างเดียว
addCap('READ', [
  'get_projects_progress', 'get_ff_plans', 'get_task_weight_hints',
  'get_checkins', 'get_timesheet', 'get_site_location',
  'get_qc_criteria', 'get_qc_inspections', 'get_qc_inspection', 'get_qc_trash', 'qc_summary',
  // มุมมองเจ้าบ้าน — บทบาท client ผ่านทาง CLIENT_ALLOWED_ACTIONS อยู่แล้ว (เช็คก่อนถึงตารางนี้)
  'client_get_overview', 'client_get_photos', 'client_get_milestones', 'client_get_payments',
  // หน้าเจ้าบ้านใหม่ — ทีมงานทุกบทบาทเปิด "พรีวิว" ได้ (เห็นเท่าที่เจ้าบ้านเห็น ไม่มีเงิน)
  'client_get_home',
]);
addCap('OPS', [
  'create_checkin',                              // ลงเวลาตัวเอง = งานหน้าไซต์
  'create_qc_inspection', 'update_qc_result', 'close_qc_inspection',
]);
addCap('MANAGE', [
  'update_project',                              // แก้ชื่อ/วันที่/มูลค่า/ปิดโครงการ
  'save_ff_plan', 'delete_ff_plan',              // แผนไทม์ไลน์รายชิ้น = งานวางแผน
  'delete_qc_inspection', 'restore_qc_inspection',
]);
addCap('FINANCE', ['create_payment', 'update_payment_info']);
// 🔒 2026-12-23: คำสั่งอ่านที่มีตัวเลขเงิน — ย้ายมาจาก READ (ดูหมายเหตุที่ TOKEN_REQUIRED)
//   get_client_finance   = สัญญาเจ้าบ้าน (มูลค่า/ยอดรับแล้ว) + งวด (ยอด/ยอดรับ) + ลิงก์สลิป/ไฟล์สัญญา
//   get_contract_files   = ลิงก์ไฟล์สัญญา (เอกสารมีราคา)
//   get_inventory_summary = มูลค่าวัสดุรับ/เบิก/คงเหลือเป็นบาท (ต้นทุนภายใน)
export const FINANCE_READ = new Set<string>(['get_client_finance', 'get_contract_files', 'get_inventory_summary']);
addCap('FINANCE', [...FINANCE_READ]);
// 🏠 หน้าเจ้าบ้าน: คัดรูป + ออก/ยกเลิกรหัสเข้าบ้าน = เรื่องภาพลักษณ์ต่อลูกค้า → ระดับหัวหน้า (เหมือน set_photo_consent)
addCap('MANAGE', [
  'client_photo_add', 'client_photo_update', 'client_photo_remove',
  'client_access_get', 'client_access_create', 'client_access_revoke',
]);
addCap('ADMIN', [
  'delete_project',                              // ลบโครงการถาวร
  // สั่งยิงรายงานเข้ากลุ่ม LINE ของบริษัทด้วยมือ — ไม่ใช่ของที่ใครก็กดได้
  '_run_line_digest', '_run_ops_digest', '_run_weekly_digest',
]);
addCap('ADMIN', [
  'create_staff', 'update_staff', 'assign_project_staff',
  'unassign_project_staff', 'get_users', 'upsert_user', 'set_user_role',
  // ย้ายรูปเก่า Drive → R2 (แตะ url ในฐานข้อมูลตรงๆ — เจ้าของ/แอดมินเท่านั้น)
  'migrate_drive_photos',
]);

// write caps ที่ต้องเช็ค project scope (auth.gs:278)
const SCOPED_CAPS: Record<string, 1> = { OPS: 1, PROCURE: 1, MANAGE: 1, FINANCE: 1 };
// บทบาทข้ามทุกโครงการ — ข้าม project scope (auth.gs:282)
const CROSS_PROJECT_ROLES: Record<string, 1> = {
  creator: 1, owner: 1, director: 1, purchaser: 1, admin: 1, hr: 1,
};

async function userProjectIds(env: Env, staffId: string): Promise<string[]> {
  if (!staffId) return [];
  try {
    const rows = await env.DB.prepare(
      `SELECT project_id FROM project_staff
       WHERE staff_id = ? AND active NOT IN ('FALSE','false','0') AND active IS NOT NULL`,
    )
      .bind(staffId)
      .all<{ project_id: string }>();
    return (rows.results ?? []).map((r) => String(r.project_id));
  } catch {
    return [];
  }
}

// migration-safe: ไม่มี token → พฤติกรรมเดิม (_requireRole_ Code.js:252)
function requireRole(action: string, role: string | undefined): void {
  if (role === 'admin') return;
  if (role === 'client') {
    if (!CLIENT_ALLOWED_ACTIONS.has(action)) {
      throw new Error('Access denied: client role cannot call ' + action);
    }
    return;
  }
  if (String(action).indexOf('client_') === 0) {
    throw new Error('Access denied: authentication required for ' + action);
  }
}

export interface AuthResult {
  actor: TokenPayload | null;
}

// ── _authorize_ (auth.gs:301) — throw เมื่อไม่มีสิทธิ์, คืน actor เมื่อผ่าน ──
export async function authorize(
  env: Env,
  action: string,
  p: Record<string, unknown>,
): Promise<AuthResult> {
  // ประตูเจ้าบ้าน: ไม่ต้องดูบัตรผ่านเลย — บัตรเก่าที่หมดอายุค้างในเครื่องต้องไม่ขวางการล็อกอินใหม่
  if (action === 'client_login') return { actor: null };

  const token = (p.auth_token || p.token) as string | undefined;

  if (!token) {
    // ไม่มี token: ถ้า ALLOW_ANON_READ ยังเปิด → พฤติกรรมเดิม; ปิดแล้ว → บังคับ login (ยกเว้น ALWAYS_OPEN)
    const anon = String(env.ALLOW_ANON_READ) === 'true';
    if (!anon && !ALWAYS_OPEN.has(action)) {
      throw new Error('authentication required');
    }
    // ปิดเฉพาะกลุ่มอันตรายก่อน แม้ยังเปิด anonymous อยู่ (ดูหมายเหตุที่ TOKEN_REQUIRED)
    if (TOKEN_REQUIRED.has(action)) {
      throw new Error('ต้องเข้าสู่ระบบด้วยบัญชี Google ก่อนจึงจะทำรายการนี้ได้');
    }
    if (await projectRequiresLogin(env, String(p.project_id || '').trim())) {
      throw new Error('โครงการนี้ต้องเข้าสู่ระบบด้วยบัญชี Google ก่อน');
    }
    if (ALWAYS_OPEN.has(action)) return { actor: null };
    requireRole(action, p.role as string | undefined);
    return { actor: null };
  }

  const payload = await verifyToken(token, env.AUTH_SECRET);
  if (!payload) throw new Error('เซสชันหมดอายุ — กรุณาเข้าสู่ระบบใหม่');

  const role = payload.role || 'foreman';

  // 🔒 คำสั่งอ่านตัวเลขเงิน: ต้องบอกโครงการเสมอ — ไม่งั้นด่าน project scope ด้านล่างจะถูกข้าม (เช็คเฉพาะเมื่อมี pid)
  if (FINANCE_READ.has(action) && !String(p.project_id ?? '').trim()) {
    throw new Error('ต้องระบุโครงการ (project_id) สำหรับ ' + action);
  }

  // creator/owner = ทำได้ทุกอย่าง
  if (role === 'creator' || role === 'owner') return { actor: payload };

  if (role === 'client') {
    if (!CLIENT_ALLOWED_ACTIONS.has(action)) {
      throw new Error('Access denied: client ทำ ' + action + ' ไม่ได้');
    }
    // 🔒 เจ้าบ้านเห็นได้แค่บ้านของตัวเอง — "ทับ" project_id ด้วยค่าที่เซิร์ฟเวอร์รู้ ไม่เชื่อหน้าเว็บ
    const cs = parseClientSid(payload.sid);
    if (cs) {
      // บัตรผ่านจากรหัสเข้าบ้าน: รุ่นต้องตรงกับรหัสปัจจุบัน (สร้างใหม่/ปิดสิทธิ์ = บัตรเก่าใช้ไม่ได้)
      if (!(await clientGenValid(env, cs.pid, cs.gen))) {
        throw new Error('ลิงก์เข้าบ้านนี้ถูกยกเลิกแล้ว — ขอลิงก์ใหม่จากทีมงาน');
      }
      p.project_id = cs.pid;
    } else {
      // เจ้าบ้านที่ล็อกอินด้วย Google (มีชื่อในตารางพนักงาน บทบาท client) → ผูกโครงการผ่าน project_staff
      const allowed = await userProjectIds(env, payload.sid);
      if (!allowed.length) throw new Error('บัญชีนี้ยังไม่ได้ผูกกับบ้านหลังใด — ติดต่อทีมงาน');
      const want = String(p.project_id || '');
      if (want && allowed.indexOf(want) === -1) throw new Error('ไม่มีสิทธิ์ดูโครงการนี้');
      p.project_id = want || allowed[0];
    }
    return { actor: payload };
  }

  const cap = ACTION_CAP[action];
  if (!cap) {
    // action ยังไม่ map → ช่วงเปลี่ยนผ่าน: อนุญาต + เตือน (เก็บกวาดทีหลัง)
    console.warn('[authorize] unmapped action (allowed): ' + action);
    return { actor: payload };
  }

  const caps = ROLE_CAPS[role] || {};
  if (!caps[cap]) {
    throw new Error('ไม่มีสิทธิ์: บทบาท "' + role + '" ทำ ' + action + ' ไม่ได้');
  }

  // project scope สำหรับ write — pm/SE/foreman ทำได้เฉพาะโครงการที่ถูก assign
  if (SCOPED_CAPS[cap] && !CROSS_PROJECT_ROLES[role]) {
    const pid = String(p.project_id || '');
    if (pid) {
      const allowed = await userProjectIds(env, payload.sid);
      if (allowed.indexOf(pid) === -1) {
        throw new Error('ไม่มีสิทธิ์ในโครงการนี้ — ติดต่อแอดมินให้เพิ่มคุณเข้าโครงการ');
      }
    }
  }

  return { actor: payload };
}

// ใช้ในชุดทดสอบ: action นี้ต้องใช้สิทธิ์อะไร (ไม่มี = ยังไม่ map)
export function actionCap(action: string): string | undefined {
  return ACTION_CAP[action];
}

// tour.ts ใช้ถามว่า "คนนี้เป็นหัวหน้าไหม" เพื่อข้ามการตรวจความเป็นเจ้าของ
export function roleHasCap(role: string | undefined, cap: string): boolean {
  if (!role) return false;
  if (role === 'creator' || role === 'owner') return true;
  return !!(ROLE_CAPS[role] || {})[cap];
}

export const VALID_AUTH_ROLES = new Set<string>([
  'creator', 'owner', 'director', 'pm', 'hr',
  'site_engineer', 'foreman', 'purchaser', 'contractor', 'client',
]);
