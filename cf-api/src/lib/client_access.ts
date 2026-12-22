// ============================================================
// client_access.ts — "รหัสเข้าบ้าน" ของเจ้าบ้าน (2026-12-22)
//
// แนวคิด: 1 โครงการ = 1 รหัส 8 ตัว (เช่น K7MP-2QXA) → แลกเป็นบัตรผ่าน (token) ที่เซิร์ฟเวอร์เซ็น
//   บัตรผ่านเจ้าบ้านฝัง "รหัสโครงการ + รุ่นของรหัส" ไว้ใน sid:  client:<project_id>:<gen>
//   → authz ทับ project_id ทุกคำขอด้วยค่าในบัตรผ่าน (เจ้าบ้านแก้ลิงก์ไปดูบ้านอื่นไม่ได้)
//   → กดสร้างรหัสใหม่/ปิดสิทธิ์ = gen เปลี่ยน → บัตรผ่านรุ่นเก่าใช้ไม่ได้ทันที
//
// ไม่เก็บตัวรหัสในฐานข้อมูล — เก็บแค่ HMAC (ลายนิ้วมือ) · ดู docs/client-portal/DECISIONS.md
// ============================================================
import type { Env } from './env.ts';

// 31 ตัว: ตัด 0/O, 1/I/L ที่อ่านสับสนออก (เจ้าบ้านอาจต้องพิมพ์เอง)
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LEN = 8;

// สุ่มรหัส — ใช้ crypto (ไม่ใช่ Math.random) + ตัดค่าที่ทำให้สุ่มเอียง (rejection sampling)
export function generateCode(): string {
  const n = CODE_ALPHABET.length;
  const limit = 256 - (256 % n); // 248 — ค่าที่ ≥ นี้ทิ้ง ไม่งั้นบางตัวอักษรออกบ่อยกว่า
  let out = '';
  while (out.length < CODE_LEN) {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < limit && out.length < CODE_LEN) out += CODE_ALPHABET[b % n];
    }
  }
  return out;
}

// รับรหัสที่เจ้าบ้านพิมพ์ (มีขีด/ช่องว่าง/ตัวเล็ก) → รูปมาตรฐาน 8 ตัวพิมพ์ใหญ่
export function normalizeCode(v: unknown): string {
  return String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatCode(code: string): string {
  return code.length === CODE_LEN ? code.slice(0, 4) + '-' + code.slice(4) : code;
}

const enc = new TextEncoder();

// ลายนิ้วมือของรหัส = HMAC-SHA256('client-code:' + รหัส, AUTH_SECRET) เป็น hex
export async function hashCode(code: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode('client-code:' + code)));
  let hex = '';
  for (const b of sig) hex += b.toString(16).padStart(2, '0');
  return hex;
}

export function clientSid(projectId: string, gen: number): string {
  return 'client:' + projectId + ':' + gen;
}

// 'client:bow-house:3' → { pid:'bow-house', gen:3 } · รูปแบบอื่น → null
export function parseClientSid(sid: unknown): { pid: string; gen: number } | null {
  const s = String(sid ?? '');
  if (!s.startsWith('client:')) return null;
  const rest = s.slice(7);
  const i = rest.lastIndexOf(':');
  if (i <= 0) return null;
  const pid = rest.slice(0, i);
  const gen = Number(rest.slice(i + 1));
  if (!pid || !Number.isInteger(gen) || gen < 1) return null;
  return { pid, gen };
}

// บัตรผ่านรุ่นนี้ยังใช้ได้ไหม (รหัสยังเปิดอยู่ + รุ่นตรงกับปัจจุบัน)
export async function clientGenValid(env: Env, pid: string, gen: number): Promise<boolean> {
  try {
    const row = await env.DB.prepare('SELECT gen, active FROM client_access WHERE project_id = ?')
      .bind(pid)
      .first<{ gen: number; active: number }>();
    return !!row && Number(row.active) === 1 && Number(row.gen) === gen;
  } catch {
    return false;
  }
}
