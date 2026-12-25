// ============================================================
// router.ts — action → handler map (149 ชื่อเดิม; Session 1 มี ping+auth)
// handler คืน "object ดิบ" (inner data) — index.ts ห่อ {ok,data} ตามกติกา wrapper
// Session 2 เพิ่ม case ที่เหลือจาก INVENTORY.md
// ============================================================
import type { Env } from './lib/env.ts';
import { pidOf } from './lib/db.ts';
import * as auth from './modules/auth.ts';
import * as checkin from './modules/checkin.ts'; // Session 2 — โมดูล 1
import * as attendance from './modules/attendance.ts'; // 2026-12-25 วันเข้าหน้างาน แผน vs จริง
import * as ffTasks from './modules/ff_tasks.ts'; // Session 2 — โมดูล 2
import * as projects from './modules/projects.ts'; // Session 2 — โมดูล 3
import * as materials from './modules/materials.ts'; // Session 2 — โมดูล 4
import * as risks from './modules/risks.ts'; // Session 2 — โมดูล 8
import * as evals from './modules/evals.ts'; // Session 2 — โมดูล 9
import * as daily from './modules/daily.ts'; // Session 2 — โมดูล 5
import * as teamsFinance from './modules/teams_finance.ts'; // Session 2 — โมดูล 6
import * as clientView from './modules/client_view.ts'; // Session 2 — โมดูล 10
import * as clientPortal from './modules/client_portal.ts'; // ★ ประตูเจ้าบ้าน + หน้าเจ้าบ้าน (2026-12-22)
import * as photos from './modules/photos.ts'; // Session 2 — โมดูล 7
import * as notifications from './modules/notifications.ts'; // Session 2 — โมดูล 11
import * as line from './modules/line_webhook.ts'; // Session 2 — โมดูล 11 (LINE digests)
import * as qc from './modules/qc.ts'; // ★ Session 3 — QC Checklist
import * as gallery from './modules/gallery.ts'; // ★ คลังรูปภาพรวม (2026-08-13)
import * as content from './modules/content.ts'; // ★ ท่อคอนเทนต์ สถานี 2-4 (2026-08-13)
import * as tour from './modules/tour.ts'; // ★ เดินดูหน้างาน 360 (2026-08-18)
import * as ffPlans from './modules/ff_plans.ts'; // ★ แผนไทม์ไลน์รายโครงการ (2026-08-29)
import * as site from './modules/site.ts'; // ★ หน้างาน SE ชั้น 1 (2026-12-23)
import * as pm from './modules/pm.ts'; // ★ หน้า PM ชั้น 2–3 (2026-12-23)

export async function route(env: Env, action: string, p: Record<string, unknown>): Promise<unknown> {
  switch (action) {
    case 'ping':
      return { pong: true, time: new Date().toISOString() };

    // 🦺 SITE — หน้างาน SE ชั้น 1 (งานวันนี้ · ติ๊กพร้อมรูป · ขอของ · รับของ · ปัญหา · เช็กลิสต์นิติ)
    case 'site_bundle':
      return site.siteBundle(env, p);
    case 'site_tasks':
      return site.siteTasks(env, p);
    case 'site_tick_task':
      return site.siteTickTask(env, p);
    case 'site_create_pr':
      return site.createPr(env, p);
    case 'site_receive_pr':
      return site.receivePr(env, p);
    case 'site_create_issue':
      return site.createIssue(env, p);
    case 'site_close_issue':
      return site.closeIssue(env, p);
    case 'site_list_issues':
      return site.listIssues(env, p);
    case 'site_set_check':
      return site.setDailyCheck(env, p);

    // 📊 PM — ภาพรวม · งวดที่เบิกได้ · ใบขอซื้อ→ใบสั่งซื้อ→จ่าย · เงินสดจริงเทียบแผน · ต้นทุนจริงเทียบประเมิน
    case 'pm_bundle':
      return pm.pmBundle(env, p);
    case 'pm_approve_pr':
      return pm.approvePr(env, p);
    case 'pm_cancel_pr':
      return pm.cancelPr(env, p);
    case 'pm_create_po':
      return pm.createPo(env, p);
    case 'pm_cancel_po':
      return pm.cancelPo(env, p);
    case 'pm_set_po_paid':
      return pm.setPoPaid(env, p);
    case 'pm_set_milestone':
      return pm.setMilestone(env, p);
    case 'pm_add_cash_entry':
      return pm.addCashEntry(env, p);
    case 'pm_delete_cash_entry':
      return pm.deleteCashEntry(env, p);

    // 📊 getAll ‼raw (Code.js:621) — aggregate สำหรับ dashboard เก่า — Session 2
    case 'getAll':
      return ffTasks.getAll(env, p);

    // 📣 CONTENT PIPELINE — ท่อคอนเทนต์ สถานี 2-4 (คัด/เขียน/เคาะ)
    case 'get_content_candidates':
      return content.getContentCandidates(env, p);
    case 'generate_content':
      return content.generateContent(env, p);
    case 'list_content':
      return content.listContent(env, p);
    case 'update_content':
      return content.updateContent(env, p);
    case 'reroll_content':
      return content.rerollContent(env, p);
    case 'get_brand_voice':
      return content.getBrandVoice(env, p);
    case 'set_photo_consent':
      return content.setPhotoConsent(env, p);
    case 'content_stats':
      return content.contentStats(env, p);

    // 🖼️ GALLERY — คลังรูปภาพรวมของโครงการ (4 แหล่ง) + ย้ายรูปเก่า Drive → R2
    case 'get_gallery':
      return gallery.getGallery(env, p);
    case 'migrate_drive_photos':
      return gallery.migrateDrivePhotos(env, p);

    // 🧭 SITE TOUR — เดินดูหน้างาน 360 (จุด → เวอร์ชัน → ภาพ) 2026-08-18
    case 'tour_get_config':
      return tour.getConfig(env, p);
    case 'tour_get_version':
      return tour.getVersion(env, p);
    case 'tour_save_plan':
      return tour.savePlan(env, p);
    case 'tour_delete_plan':
      return tour.deletePlan(env, p);
    case 'tour_save_point':
      return tour.savePoint(env, p);
    case 'tour_delete_point':
      return tour.deletePoint(env, p);
    case 'tour_restore_point':
      return tour.restorePoint(env, p);
    case 'tour_get_trash':
      return tour.getTrash(env, p);
    case 'tour_purge':
      return tour.purgeItem(env, p);
    case 'tour_save_link':
      return tour.saveLink(env, p);
    case 'tour_delete_link':
      return tour.deleteLink(env, p);
    case 'tour_create_version':
      return tour.createVersion(env, p);
    case 'tour_update_version':
      return tour.updateVersion(env, p);
    case 'tour_publish_version':
      return tour.publishVersion(env, p);
    case 'tour_delete_version':
      return tour.deleteVersion(env, p);
    case 'tour_restore_version':
      return tour.restoreVersion(env, p);
    case 'tour_upload_shot':
      return tour.uploadShot(env, p);
    case 'tour_update_shot':
      return tour.updateShot(env, p);
    case 'tour_delete_shot':
      return tour.deleteShot(env, p);
    case 'tour_save_pin':
      return tour.savePin(env, p);
    case 'tour_delete_pin':
      return tour.deletePin(env, p);
    case 'tour_resolve_pin':
      return tour.resolvePin(env, p);

    // 📷 PHOTOS / FILES / AI BILL (Code.js) — Session 2 โมดูล 7 (upload = R2 gated)
    case 'get_photos':
      return photos.getPhotos(env);
    case 'add_photo':
      return photos.addPhoto(env, p);
    case 'upload_photo':
      return photos.uploadPhoto(env, p);
    case 'get_material_photos':
      return photos.getMaterialPhotos(env, p);
    case 'get_task_photos':
      return photos.getTaskPhotos(env, p);
    case 'get_transaction_photos':
      return photos.getTransactionPhotos(env, p);
    case 'delete_photo':
      return photos.deletePhoto(env, p);
    case 'delete_task_photo':
      return photos.deleteTaskPhoto(env, p);
    case 'scan_bill':
      return photos.scanBill(env, p);
    case 'confirm_bill_items':
      return photos.confirmBillItems(env, p);
    case 'upload_contract_file': // ‼raw
      return photos.uploadContractFile(env, p);
    case 'get_contract_files':
      return photos.getContractFiles(env, p);
    case 'delete_contract_file':
      return photos.deleteContractFile(env, p);
    case 'upload_log_photo': // ‼raw
      return photos.uploadLogPhoto(env, p);
    case 'upload_payment_slip': // ‼raw
      return photos.uploadPaymentSlip(env, p);
    case 'delete_payment_slip':
      return photos.deletePaymentSlip(env, p);

    // 🔔 NOTIFICATIONS (notifications.gs) — Session 2 โมดูล 11
    case 'get_notifications':
      return notifications.getNotifications(env, p);

    // 💬 LINE digests สั่งเอง (cron handlers เดียวกัน — line.gs) — Session 2 โมดูล 11
    case '_run_line_digest':
      return line.lineDailyDigest(env, p);
    case '_run_ops_digest':
      return line.lineOpsDigest(env, p);
    case '_run_weekly_digest':
      return line.lineWeeklyDigest(env, p);

    // 👁️ CLIENT VIEW (read-only, whitelist) — Session 2 โมดูล 10
    case 'client_get_overview':
      return clientView.clientGetOverview(env, p);
    case 'client_get_photos':
      return clientView.clientGetPhotos(env, p);
    case 'client_get_milestones':
      return clientView.clientGetMilestones(env, p);
    case 'client_get_payments':
      return clientView.clientGetPayments(env, p);

    // 🏠 CLIENT PORTAL — ประตูเจ้าบ้าน + หน้าเจ้าบ้าน (docs/client-portal/DECISIONS.md)
    case 'client_login':
      return clientPortal.clientLogin(env, p);
    case 'client_get_home':
      return clientPortal.clientGetHome(env, p);
    case 'client_photo_add':
      return clientPortal.clientPhotoAdd(env, p);
    case 'client_photo_update':
      return clientPortal.clientPhotoUpdate(env, p);
    case 'client_photo_remove':
      return clientPortal.clientPhotoRemove(env, p);
    case 'client_access_get':
      return clientPortal.clientAccessGet(env, p);
    case 'client_access_create':
      return clientPortal.clientAccessCreate(env, p);
    case 'client_access_revoke':
      return clientPortal.clientAccessRevoke(env, p);

    // 👷 TEAMS / CONTRACTS / MILESTONES / STAFF / CLIENT-FINANCE — Session 2 โมดูล 6
    case 'get_teams_bundle':
      return teamsFinance.getTeamsBundle(env, p);
    case 'get_teams':
      return teamsFinance.getTeamsAction(env, p);
    case 'team_checkin':
      return teamsFinance.teamCheckin(env, p);
    case 'create_team':
      return teamsFinance.createTeam(env, p);
    case 'update_team':
      return teamsFinance.updateTeam(env, p);
    case 'delete_team':
      return teamsFinance.deleteTeam(env, p);
    case 'get_project_teams':
      return teamsFinance.getProjectTeams(env, p);
    case 'assign_project_team':
      return teamsFinance.assignProjectTeam(env, p);
    case 'unassign_project_team':
      return teamsFinance.unassignProjectTeam(env, p);
    case 'create_contract':
      return teamsFinance.createContract(env, p);
    case 'update_contract':
      return teamsFinance.updateContract(env, p);
    case 'create_milestone':
      return teamsFinance.createMilestone(env, p);
    case 'update_milestone':
      return teamsFinance.updateMilestone(env, p);
    case 'create_staff':
      return teamsFinance.createStaff(env, p);
    case 'update_staff':
      return teamsFinance.updateStaff(env, p);
    case 'get_all_staff':
      return teamsFinance.getAllStaff(env);
    case 'get_project_staff':
      return teamsFinance.getProjectStaff(env, p);
    case 'assign_project_staff':
      return teamsFinance.assignProjectStaff(env, p);
    case 'unassign_project_staff':
      return teamsFinance.unassignProjectStaff(env, p);
    case 'get_client_finance':
      return teamsFinance.getClientFinance(env, p);
    case 'get_contractors':
      return teamsFinance.getContractorsAction(env, p);
    case 'create_contractor':
      return teamsFinance.createContractor(env, p);
    case 'detect_unknowns':
      return teamsFinance.detectUnknowns(env, p);

    // 🔐 AUTH (auth.gs + login Code.js:894)
    case 'login':
      return auth.login(env, p);
    case 'login_google':
      return auth.loginGoogle(env, p);
    case 'get_me':
      return auth.getMe(env, p);
    case 'get_users':
      return auth.getUsers(env);
    case 'upsert_user':
      return auth.upsertUser(env, p);
    case 'set_user_role':
      return auth.setUserRole(env, p);

    // 📝 DAILY / ACTIVITY / AI (Code.js) — Session 2 โมดูล 5
    case 'get_daily_reports':
      return daily.getDailyReports(env, p);
    case 'get_daily_report':
      return daily.getDailyReport(env, p);
    case 'create_daily':
      return daily.createDaily(env, p);
    case 'auto_detect_daily':
      return daily.autoDetectDaily(env, p);
    case 'generate_daily_summary':
      return daily.generateDailySummary(env, p);
    case 'delete_daily':
      return daily.deleteDaily(env, p);
    case 'add_quick_log':
      return daily.addQuickLog(env, p);
    case 'ai_summary':
      return daily.aiSummary(env, p);
    case 'add_activity_log':
      return daily.addActivityLog(env, p);
    case 'get_activity_feed':
      return daily.getActivityFeed(env, p);
    case 'get_material_transactions':
      return daily.getMaterialTransactions(env, p);
    case 'delete_activity_log':
      return daily.deleteActivityLog(env, p);
    case 'untick_task_from_log':
      return daily.untickTaskFromLog(env, p);
    case 'generate_daily_summary_v2':
      return daily.generateDailySummaryV2(env, p);
    case 'save_ai_summary':
      return daily.saveAiSummary(env, p);
    case 'get_saved_summary':
      return daily.getSavedSummary(env, p);
    case 'parse_activity_text':
      return daily.parseActivityText(env, p);
    case 'suggest_task_from_log':
      return daily.suggestTaskFromLog(env, p);
    case 'confirm_task_tick':
      return daily.confirmTaskTick(env, p);
    case 'get_today_stats':
      return daily.getTodayStats(env, p);
    case 'get_daily_bundle':
      return daily.getDailyBundle(env, p);

    // 📊 EVALUATIONS (evaluations.gs) — Session 2 โมดูล 9
    case 'get_eval_config':
      return evals.getEvalConfig();
    case 'get_evals':
      return evals.getEvals(env, p);
    case 'get_eval_summary':
      return evals.getEvalSummary(env, p);
    case 'create_eval':
      return evals.createEval(env, p);
    case 'update_eval':
      return evals.updateEval(env, p);
    case 'delete_eval':
      return evals.deleteEval(env, p);

    // ⚠️ RISKS (risks.gs) — Session 2 โมดูล 8
    case 'create_risk':
      return risks.createRisk(env, p);
    case 'update_risk':
      return risks.updateRisk(env, p);
    case 'delete_risk':
      return risks.deleteRisk(env, p);
    case 'clone_risks':
      return risks.cloneRisks(env, p);

    // 📦 MATERIALS / BOQ / INVENTORY / AI (Code.js) — Session 2 โมดูล 4
    case 'get_suppliers':
      return materials.getSuppliers(env);
    case 'create_supplier':
      return materials.createSupplier(env, p);
    case 'get_materials':
      return materials.getMaterialsAction(env, p);
    case 'get_material':
      return materials.getMaterial(env, p);
    case 'create_material':
      return materials.createMaterial(env, p);
    case 'update_material':
      return materials.updateMaterial(env, p);
    case 'deactivate_material':
      return materials.deactivateMaterial(env, p);
    case 'delete_material':
      return materials.deleteMaterial(env, p);
    case 'get_transactions':
      return materials.getTransactionsAction(env, p);
    case 'receive_material':
      return materials.receiveMaterial(env, p);
    case 'withdraw_material':
      return materials.withdrawMaterial(env, p);
    case 'count_material':
      return materials.countMaterial(env, p);
    case 'parse_material_log':
      return materials.parseMaterialLog(env, p);
    case 'confirm_material_log':
      return materials.confirmMaterialLog(env, p);
    case 'check_stock_for_items':
      return materials.checkStockForItems(env, p);
    case 'get_boq':
      return materials.getBoqAction(env, p);
    case 'create_boq':
      return materials.createBOQ(env, p);
    case 'check_boq_status':
      return materials.checkBoqStatus(env, p);
    case 'get_inventory_summary':
      return materials.getInventorySummary(env, p);
    case 'update_material_prices':
      return materials.updateMaterialPrices(env, p);
    case 'get_ai_alerts':
      return materials.getAiAlerts(env, p);

    // 🏗️ PROJECTS registry (projects_patch.gs) — Session 2 โมดูล 3
    case 'get_projects':
      return projects.getProjects(env);
    case 'create_project':
      return projects.createProject(env, p);
    case 'update_project':
      return projects.updateProject(env, p);
    case 'delete_project':
      return projects.deleteProject(env, p);
    case 'get_projects_progress':
      return projects.getProjectsProgress(env);

    // 📅 แผนไทม์ไลน์ (Gantt) รายโครงการ — ย้ายออกจาก CONFIG.GANTT_PLAN (2026-08-29)
    case 'get_ff_plans':
      return ffPlans.getFFPlans(env, pidOf(p)); // 🔒 ไม่เดาโครงการ (2026-12-23)
    case 'save_ff_plan':
      return ffPlans.saveFFPlan(env, p);
    case 'delete_ff_plan':
      return ffPlans.deleteFFPlan(env, p);

    // 📋 FF / TASKS / PAYMENTS (Code.js + projects_wizard.gs) — Session 2 โมดูล 2
    case 'get_ff_list':
      return ffTasks.getFfListAction(env, p);
    case 'get_tasks':
      return ffTasks.getTasksAction(env, p);
    case 'updateTask': // ‼raw
      return ffTasks.updateTask(env, p);
    case 'updatePayment': // ‼raw
      return ffTasks.updatePayment(env, p);
    case 'create_payment':
      return ffTasks.createPayment(env, p);
    case 'update_payment_info':
      return ffTasks.updatePaymentInfo(env, p);
    case 'create_ff':
      return ffTasks.createFF(env, p);
    case 'create_ff_batch':
      return ffTasks.createFFBatch(env, p);
    case 'update_ff':
      return ffTasks.updateFF(env, p);
    case 'delete_ff':
      return ffTasks.deleteFF(env, p);
    case 'clone_project':
      return ffTasks.cloneProject(env, p);
    case 'get_task_weight_hints':
      return ffTasks.getTaskWeightHints(env);

    // ⏰ CHECK-IN / TIMESHEET (checkin.gs) — Session 2 โมดูล 1
    case 'create_checkin':
      return checkin.createCheckin(env, p);
    case 'get_checkins':
      return checkin.getCheckins(env, p);
    case 'get_timesheet':
      return checkin.getTimesheet(env, p);
    case 'get_site_attendance':
      return attendance.getSiteAttendance(env, p);
    case 'get_attendance_all':
      return checkin.getAttendanceAll(env, p);
    case 'update_checkin':
      return checkin.updateCheckin(env, p);
    case 'set_id_card':
      return checkin.setIdCard(env, p);
    case 'get_site_location':
      return checkin.getSiteLocationAction(env, p);
    case 'set_site_location':
      return checkin.setSiteLocation(env, p);
    case 'delete_checkin':
      return checkin.deleteCheckin(env, p);

    // ✅ QC — Quality Checklist (Session 3, ฟีเจอร์ใหม่)
    case 'get_qc_criteria':
      return qc.getQcCriteria(env);
    case 'get_qc_inspections':
      return qc.getQcInspections(env, p);
    case 'get_qc_inspection':
      return qc.getQcInspection(env, p);
    case 'create_qc_inspection':
      return qc.createQcInspection(env, p);
    case 'update_qc_result':
      return qc.updateQcResult(env, p);
    case 'close_qc_inspection':
      return qc.closeQcInspection(env, p);
    case 'delete_qc_inspection':
      return qc.deleteQcInspection(env, p);
    case 'restore_qc_inspection':
      return qc.restoreQcInspection(env, p);
    case 'get_qc_trash':
      return qc.getQcTrash(env, p);
    case 'qc_summary':
      return qc.qcSummary(env, p);

    default:
      // Session 2 จะเติม 131 actions ที่เหลือ — ระหว่างนี้ error ชัดเจน
      throw new Error('Unknown action: ' + action);
  }
}
