-- ============================================================
-- 0011_client_portal.sql — ประตูเจ้าบ้าน + อัลบั้มรูปที่เจ้าบ้านเห็น (2026-12-22)
--
-- ที่มา: เดิมเจ้าบ้านทุกบ้านใช้รหัสผ่านรวมอันเดียว และระบบไม่รู้ว่าเจ้าบ้านเป็นของบ้านไหน
--   → แก้ ?project= ในลิงก์ก็เห็นบ้านคนอื่น · ดู docs/client-portal/DECISIONS.md
--
-- ⚠️ additive-only — เพิ่ม 2 ตารางใหม่ ไม่แตะตารางเดิม (ถอยโค้ดได้โดยไม่ต้องถอยฐานข้อมูล)
-- ============================================================

-- รหัสเข้าบ้าน: 1 โครงการ = 1 รหัสที่ใช้อยู่
--   code_hash = HMAC-SHA256(รหัส, AUTH_SECRET) — ไม่เก็บตัวรหัสจริง (ฐานข้อมูลหลุด รหัสไม่หลุด)
--   gen       = รุ่นของรหัส · สร้างใหม่/ปิดสิทธิ์ = gen+1 → บัตรผ่านเจ้าบ้านรุ่นเก่าใช้ไม่ได้ทันที
--   active    = 0 เมื่อทีมงานกด "ปิดการเข้าถึง"
CREATE TABLE client_access (
  project_id    TEXT PRIMARY KEY,
  code_hash     TEXT,
  code_hint     TEXT,           -- 2 ตัวท้ายของรหัส ไว้ให้ทีมงานจำได้ว่าส่งรหัสไหนไป
  gen           INTEGER NOT NULL DEFAULT 1,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT,
  created_by    TEXT,
  last_login_at TEXT,
  login_count   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_client_access_hash ON client_access (code_hash);

-- อัลบั้มเจ้าบ้าน: รูปที่ "ทีมงานคัดแล้ว" ว่าให้เจ้าบ้านเห็น แยกตามห้อง
--   source_id = id ในคลังรูป (เช่น 'daily:LOG-0012') — กันเพิ่มรูปเดิมซ้ำ
--   url       = เซิร์ฟเวอร์คัดลอกจากคลังรูปของโครงการนั้นเอง (ไม่รับ url จากหน้าเว็บ)
--   removed_at= นำออกแล้ว (ลบแบบอ่อน เก็บประวัติไว้)
CREATE TABLE client_photos (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL,
  room        TEXT NOT NULL,
  source_id   TEXT,
  url         TEXT NOT NULL,
  caption     TEXT DEFAULT '',
  taken_date  TEXT,
  sort        INTEGER DEFAULT 0,
  added_by    TEXT,
  added_at    TEXT,
  removed_at  TEXT,
  is_cover    INTEGER DEFAULT 0   -- 1 = ภาพปกหน้าเจ้าบ้าน (มีได้ 1 รูปต่อโครงการ · ไม่มี = ใช้ภาพล่าสุด)
);
CREATE INDEX idx_client_photos_proj ON client_photos (project_id, room);

-- กันเดารหัสรัวๆ: นับครั้งที่กรอกผิดต่อ IP ในช่วง 15 นาที (เกิน 20 ครั้ง = พักก่อน)
CREATE TABLE client_login_fails (
  ip           TEXT PRIMARY KEY,
  fails        INTEGER NOT NULL DEFAULT 0,
  window_start TEXT
);
