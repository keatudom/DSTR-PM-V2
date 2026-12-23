-- ============================================================
-- 0012_pm_layer.sql — ชั้นบริหารโครงการ (PM/SE) สำหรับโครงการใหม่ (2026-12-23)
--
-- ที่มา: เจ้าของงานเคาะ 23 ธ.ค. 2569 — ต่อยอด DSTR-PM เป็นแพลตฟอร์มกลางตัวเดียว
--   ให้ SE ใช้หน้างานได้จริง (งานวันนี้ · ติ๊กเสร็จพร้อมรูป · ขอของ · รับของ · ปัญหา)
--   และให้ PM เห็นแผน/จัดซื้อ/งวด/เงินสด ในที่เดียว
--
-- ⚠️ additive-only: ไม่ DROP / ไม่ RENAME / ไม่ UPDATE หรือ DELETE แถวเดิม
--    ตารางใหม่ทั้งหมดเริ่มว่าง → บ้านคุณโบว์ (bow-house) ไม่มีแถวในตารางใหม่ ทำงานเหมือนเดิม
-- ⚠️ ไม่มีตัวเลขเงินของโครงการใดในไฟล์นี้ — ข้อมูลโครงการนำเข้าด้วยตัวนำเข้าภายนอกคลังโค้ด
-- ============================================================

-- ── (ก) แผนรายวัน: ต่อคอลัมน์ให้ตาราง tasks เดิม ─────────────
-- plan_key  = รหัสงานในแผนต้นทาง (เช่น A1, S1) ใช้อ้างอิงงานก่อนหน้า
-- preds     = JSON array ของ plan_key งานก่อนหน้า
-- team      = ทีม/ผู้รับผิดชอบตามแผน
-- kind      = site (งานหน้างาน) · task (งานสำนักงาน/ผลิต) · wait (รอ) · ms (หมุด) · off (นอกพื้นที่)
-- base_start/base_end = วันตามแผนเส้นเทียบ (แผนลูกค้า) — ไว้ดูว่าช้า/เร็วกว่าที่สัญญาไว้
-- photo_required = 'TRUE' → ติ๊กเสร็จต้องแนบรูป
ALTER TABLE tasks ADD COLUMN plan_key TEXT DEFAULT '';
ALTER TABLE tasks ADD COLUMN preds TEXT DEFAULT '';
ALTER TABLE tasks ADD COLUMN team TEXT DEFAULT '';
ALTER TABLE tasks ADD COLUMN kind TEXT DEFAULT '';
ALTER TABLE tasks ADD COLUMN base_start TEXT DEFAULT '';
ALTER TABLE tasks ADD COLUMN base_end TEXT DEFAULT '';
ALTER TABLE tasks ADD COLUMN photo_required TEXT DEFAULT '';

-- งาน 1 งานครอบได้หลายรหัสชิ้นงาน (เช่น วัดแม่แบบหินครอบหลาย BF)
CREATE TABLE task_codes (
  project_id TEXT NOT NULL,
  task_id    TEXT NOT NULL,
  ff_code    TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id, ff_code)
);
CREATE INDEX idx_task_codes_code ON task_codes (project_id, ff_code);

-- ── (ข) ต้นทุนรายรหัส ────────────────────────────────────────
-- bucket = mat (วัสดุ) · sub (ผู้รับเหมา) · site (หน้างาน) · mgmt (บริหาร) · price (ราคาขาย)
-- source_hash = ลายนิ้วมือไฟล์ต้นทาง ใช้ตรวจว่านำเข้าจากไฟล์รุ่นไหน
CREATE TABLE cost_lines (
  project_id    TEXT NOT NULL,
  ff_code       TEXT NOT NULL,
  bucket        TEXT NOT NULL,
  amount        REAL NOT NULL DEFAULT 0,
  version_label TEXT NOT NULL DEFAULT '',
  source_file   TEXT DEFAULT '',
  source_hash   TEXT DEFAULT '',
  imported_at   TEXT DEFAULT '',
  PRIMARY KEY (project_id, ff_code, bucket, version_label)
);

-- ── (ค) จัดซื้อ: ใบขอซื้อ → ใบสั่งซื้อ → รับของ ──────────────
-- source = import (มาจากแผนจัดซื้อ) · site (SE ขอจากหน้างาน)
-- status = planned (ในแผน ยังไม่ขอ) · requested (SE/PM ขอแล้ว) · approved · ordered · received · cancelled
CREATE TABLE purchase_requests (
  pr_id         TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  name          TEXT NOT NULL,
  type          TEXT DEFAULT '',
  type_label    TEXT DEFAULT '',
  codes         TEXT DEFAULT '',       -- JSON array ของรหัสชิ้นงาน
  qty           REAL,
  unit          TEXT DEFAULT '',
  est_cost      REAL,
  lead_said     INTEGER,               -- ระยะรอของที่ร้านบอก (วัน)
  lead_plan     INTEGER,               -- ระยะรอของที่วางแผน (วัน)
  gate          TEXT DEFAULT '',       -- plan_key ของหมุดที่ต้องผ่านก่อนสั่ง (เช่น อนุมัติแบบ)
  plan_pr_date  TEXT DEFAULT '',
  plan_po_date  TEXT DEFAULT '',
  plan_pay_date TEXT DEFAULT '',
  need_date     TEXT DEFAULT '',
  need_task     TEXT DEFAULT '',       -- plan_key ของงานที่ต้องใช้ของ
  slack         INTEGER,
  credit_group  TEXT DEFAULT '',
  flags         TEXT DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'planned',
  source        TEXT NOT NULL DEFAULT 'import',
  requested_by  TEXT DEFAULT '',
  requested_at  TEXT DEFAULT '',
  note          TEXT DEFAULT '',
  po_id         TEXT DEFAULT '',
  created_at    TEXT DEFAULT ''
);
CREATE INDEX idx_pr_project ON purchase_requests (project_id, status, need_date);

CREATE TABLE purchase_orders (
  po_id         TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  supplier_id   TEXT DEFAULT '',
  supplier_name TEXT DEFAULT '',
  po_date       TEXT DEFAULT '',
  amount        REAL,
  credit_days   INTEGER,
  pay_due       TEXT DEFAULT '',
  paid_date     TEXT DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'draft',  -- draft · approved · sent · received · paid · cancelled
  approved_by   TEXT DEFAULT '',
  notes         TEXT DEFAULT '',
  created_by    TEXT DEFAULT '',
  created_at    TEXT DEFAULT ''
);
CREATE INDEX idx_po_project ON purchase_orders (project_id, status);

CREATE TABLE receipts (
  receipt_id    TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL,
  pr_id         TEXT DEFAULT '',
  po_id         TEXT DEFAULT '',
  received_date TEXT DEFAULT '',
  qty           REAL,
  photo_url     TEXT DEFAULT '',
  r2_key        TEXT DEFAULT '',
  received_by   TEXT DEFAULT '',
  note          TEXT DEFAULT '',
  created_at    TEXT DEFAULT ''
);
CREATE INDEX idx_receipts_project ON receipts (project_id, received_date);

-- เครดิตร้าน (กี่วัน · กลุ่มเครดิต) ต่อท้ายตารางร้านเดิม
ALTER TABLE suppliers ADD COLUMN credit_days INTEGER;
ALTER TABLE suppliers ADD COLUMN credit_group TEXT DEFAULT '';

-- ── (ง) งวดผูกงาน → ระบบบอก "งวดนี้เบิกได้" ─────────────────
-- งวด (ตาราง milestones เดิม · ลูกค้าหรือผู้รับเหมา) ↔ งานในแผนที่ต้องเสร็จก่อนเบิก
CREATE TABLE claim_links (
  project_id   TEXT NOT NULL,
  milestone_id TEXT NOT NULL,
  task_id      TEXT NOT NULL,
  rule         TEXT NOT NULL DEFAULT 'done',
  PRIMARY KEY (project_id, milestone_id, task_id)
);
ALTER TABLE milestones ADD COLUMN plan_date TEXT DEFAULT '';       -- วันที่ตามแผนว่างวดนี้เบิกได้
ALTER TABLE milestones ADD COLUMN plan_recv_date TEXT DEFAULT '';  -- วันที่ตามแผนว่าเงินเข้า

-- ── (จ) เงินสด: ตามแผน + จริง ────────────────────────────────
-- cash_plan = ยอดเงินสดคงเหลือตามแผนรายวัน (แผน × ชุดงวด)
CREATE TABLE cash_plan (
  project_id TEXT NOT NULL,
  plan       TEXT NOT NULL,
  scheme     TEXT NOT NULL,
  date       TEXT NOT NULL,
  balance    REAL NOT NULL,
  PRIMARY KEY (project_id, plan, scheme, date)
);
-- cash_entries = เงินเข้า–ออกจริงที่ไม่ได้มาจากงวดหรือใบสั่งซื้อ (เช่น ค่าที่พัก ค่าแรงรายวัน)
CREATE TABLE cash_entries (
  entry_id   TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  date       TEXT NOT NULL,
  direction  TEXT NOT NULL,            -- in · out
  category   TEXT DEFAULT '',
  amount     REAL NOT NULL,
  ref_type   TEXT DEFAULT '',
  ref_id     TEXT DEFAULT '',
  note       TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);
CREATE INDEX idx_cash_entries_project ON cash_entries (project_id, date);

-- ── หน้างาน: ปัญหา + เช็กลิสต์ก่อนเลิกงาน ───────────────────
CREATE TABLE site_issues (
  issue_id   TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  date       TEXT DEFAULT '',
  ff_code    TEXT DEFAULT '',
  task_id    TEXT DEFAULT '',
  text       TEXT NOT NULL,
  photo_url  TEXT DEFAULT '',
  r2_key     TEXT DEFAULT '',
  severity   TEXT DEFAULT 'normal',    -- normal · urgent
  status     TEXT NOT NULL DEFAULT 'open',
  owner      TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT DEFAULT '',
  closed_by  TEXT DEFAULT '',
  closed_at  TEXT DEFAULT '',
  close_note TEXT DEFAULT ''
);
CREATE INDEX idx_site_issues_project ON site_issues (project_id, status);

-- check_key มาจากรายการเช็กลิสต์ใน projects.settings.site_rules.checks (ไม่ฝังในโค้ด)
CREATE TABLE daily_checks (
  project_id TEXT NOT NULL,
  date       TEXT NOT NULL,
  check_key  TEXT NOT NULL,
  done       TEXT NOT NULL DEFAULT 'TRUE',
  photo_url  TEXT DEFAULT '',
  r2_key     TEXT DEFAULT '',
  checked_by TEXT DEFAULT '',
  checked_at TEXT DEFAULT '',
  note       TEXT DEFAULT '',
  PRIMARY KEY (project_id, date, check_key)
);
