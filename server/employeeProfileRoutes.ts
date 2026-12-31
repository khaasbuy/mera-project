import path from 'node:path';
import type { Request, Response, Router } from 'express';
import { getDb, writeAuditLog } from './db';
import { requirePermission } from './auth';
import {
  employeeDocumentUpdateSchema,
  employeeDocumentUploadSchema,
  employeePhotoUploadSchema,
  employeeProfileUpdateSchema,
} from './validation';
import type { EmploymentStatus } from '../src/types/erp';

export const PHOTO_ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const DOC_ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_EMPLOYMENT_STATUSES: EmploymentStatus[] = [
  'Active',
  'Inactive',
  'On Leave',
  'Resigned',
  'Terminated',
];

export function statusToIsActive(status: string | undefined | null, fallback = 1): number {
  if (!status) return fallback ? 1 : 0;
  if (status === 'Active' || status === 'On Leave') return 1;
  if (status === 'Inactive' || status === 'Resigned' || status === 'Terminated') return 0;
  return fallback ? 1 : 0;
}

export function normalizeEmploymentStatus(status: unknown, isActive: unknown): EmploymentStatus {
  const s = String(status || '').trim() as EmploymentStatus;
  if (ALLOWED_EMPLOYMENT_STATUSES.includes(s)) return s;
  return Number(isActive) === 0 ? 'Inactive' : 'Active';
}

export function sanitizeDisplayFileName(raw: string, fallback = 'document'): string {
  const base = path.basename(String(raw || fallback).trim());
  const cleaned = base.replace(/[\r\n\t"';\\/:*?<>|]/g, '_').replace(/\s+/g, ' ').trim();
  return (cleaned || fallback).slice(0, 180);
}

export function detectMagicMime(bytes: Buffer): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

export interface ParsedBinaryUpload {
  ok: true;
  mime: string;
  buffer: Buffer;
  size: number;
}

export interface ParsedBinaryError {
  ok: false;
  error: string;
}

export function parseAndVerifyDataUrl(
  dataUrl: string,
  allowedMimes: Set<string>,
  maxBytes: number
): ParsedBinaryUpload | ParsedBinaryError {
  const raw = String(dataUrl || '').trim();
  const match = /^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(raw);
  if (!match) {
    return { ok: false, error: 'Invalid file encoding. Please upload a valid file.' };
  }
  let declaredMime = match[1].toLowerCase();
  if (declaredMime === 'image/jpg') declaredMime = 'image/jpeg';

  if (!allowedMimes.has(declaredMime)) {
    return {
      ok: false,
      error: allowedMimes.has('application/pdf')
        ? 'Only JPG, JPEG, PNG, WEBP, and PDF files are allowed.'
        : 'Only JPG, JPEG, PNG, and WEBP images are allowed.',
    };
  }

  const base64Body = match[2].replace(/\s+/g, '');
  if (!base64Body) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }

  const approxBytes = Math.floor((base64Body.length * 3) / 4);
  if (approxBytes > maxBytes + 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `File exceeds the maximum allowed size of ${mb} MB.` };
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty or corrupted.' };
  }
  if (buffer.length > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `File exceeds the maximum allowed size of ${mb} MB.` };
  }

  const detectedMime = detectMagicMime(buffer);
  if (!detectedMime || !allowedMimes.has(detectedMime)) {
    return { ok: false, error: 'File content does not match an allowed image or PDF format.' };
  }

  return { ok: true, mime: detectedMime, buffer, size: buffer.length };
}

export function blobToDataUrl(blob: unknown, mime: unknown): string {
  const cleanMime = String(mime || '').toLowerCase();
  if (!blob || !PHOTO_ALLOWED_MIMES.has(cleanMime)) return '';
  if (Buffer.isBuffer(blob)) {
    return blob.length > 0 ? `data:${cleanMime};base64,${blob.toString('base64')}` : '';
  }
  if (blob instanceof Uint8Array) {
    return blob.byteLength > 0 ? `data:${cleanMime};base64,${Buffer.from(blob).toString('base64')}` : '';
  }
  return '';
}

export interface AuthUserLike {
  id: number;
  username: string;
  full_name?: string;
  role_name: string;
  permissions: string[];
}

export function canManageEmployees(user?: AuthUserLike): boolean {
  if (!user) return false;
  return user.role_name === 'Administrator' || user.permissions.includes('employees.manage');
}

export function canViewSalaryForUser(user?: AuthUserLike, linkedUserId?: unknown): boolean {
  if (!user) return false;
  if (user.role_name === 'Administrator') return true;
  if (user.permissions.includes('employees.manage') || user.permissions.includes('salaries.view')) return true;
  return Number(linkedUserId || 0) === Number(user.id || -1);
}

export function canViewPiiForUser(user?: AuthUserLike, linkedUserId?: unknown): boolean {
  if (!user) return false;
  if (canManageEmployees(user)) return true;
  return Number(linkedUserId || 0) === Number(user.id || -1);
}

export function sanitizeEmployeeRow(
  raw: Record<string, unknown>,
  user?: AuthUserLike,
  documentsCount?: number
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...raw };
  const photoDataUrl = blobToDataUrl(copy.photo_blob, copy.photo_mime);
  delete copy.photo_blob;
  copy.photo_data_url = photoDataUrl;
  copy.has_photo = Boolean(photoDataUrl);
  copy.employment_status = normalizeEmploymentStatus(copy.employment_status, copy.is_active);
  if (documentsCount !== undefined) {
    copy.documents_count = documentsCount;
  }

  const allowSalary = canViewSalaryForUser(user, copy.linked_user_id);
  const allowPii = canViewPiiForUser(user, copy.linked_user_id);

  if (!allowSalary) {
    copy.monthly_salary = 0;
    copy.salary_restricted = true;
  } else {
    copy.salary_restricted = false;
  }

  if (!allowPii) {
    copy.father_name = '';
    copy.email = '';
    copy.cnic = '';
    copy.date_of_birth = '';
    copy.address = '';
    copy.emergency_contact = '';
    copy.pii_restricted = true;
  } else {
    copy.pii_restricted = false;
  }

  return copy;
}

export interface ProfileFieldDiff {
  field: string;
  label: string;
  old_value: string;
  new_value: string;
}

const TRACKED_PROFILE_FIELDS: Array<[string, string]> = [
  ['employee_code', 'Employee ID'],
  ['full_name', 'Full Name'],
  ['father_name', "Father's Name"],
  ['phone', 'Phone Number'],
  ['email', 'Email Address'],
  ['cnic', 'CNIC Number'],
  ['date_of_birth', 'Date of Birth'],
  ['address', 'Home Address'],
  ['joining_date', 'Joining Date'],
  ['designation', 'Designation'],
  ['department', 'Department'],
  ['monthly_salary', 'Basic Salary'],
  ['salary_type', 'Salary Type'],
  ['employment_status', 'Employment Status'],
  ['emergency_contact', 'Emergency Contact'],
  ['notes', 'Notes'],
];

export function diffProfileFields(
  prev: Record<string, unknown>,
  next: Record<string, unknown>
): ProfileFieldDiff[] {
  const diffs: ProfileFieldDiff[] = [];
  for (const [key, label] of TRACKED_PROFILE_FIELDS) {
    const oldVal = prev[key] === null || prev[key] === undefined ? '' : String(prev[key]);
    const newVal = next[key] === null || next[key] === undefined ? '' : String(next[key]);
    if (key === 'monthly_salary') {
      if (Math.abs((Number(prev[key]) || 0) - (Number(next[key]) || 0)) > 0.001) {
        diffs.push({ field: key, label, old_value: oldVal || '0', new_value: newVal || '0' });
      }
      continue;
    }
    if (oldVal.trim() !== newVal.trim()) {
      diffs.push({ field: key, label, old_value: oldVal || '—', new_value: newVal || '—' });
    }
  }
  return diffs;
}

export function writeEmployeeProfileLog(
  employeeId: number,
  action: string,
  changes: ProfileFieldDiff[],
  reason: string,
  editedBy: string
): void {
  getDb()
    .prepare(
      `INSERT INTO employee_profile_logs (employee_id, action, changes_json, reason, edited_by)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(employeeId, action, JSON.stringify(changes), reason || '', editedBy || 'system');
}

function parseId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function canViewEmployeeProfile(req: Request, emp: Record<string, unknown>): boolean {
  const u = req.authUser;
  if (!u) return false;
  if (
    u.role_name === 'Administrator' ||
    u.permissions.includes('employees.manage') ||
    u.permissions.includes('attendance.manage') ||
    u.permissions.includes('salaries.view') ||
    u.permissions.includes('leaves.manage') ||
    u.permissions.includes('overtime.manage')
  ) {
    return true;
  }
  return Number(emp.linked_user_id || 0) === Number(u.id || -1);
}

export function registerEmployeeProfileRoutes(router: Router): void {
  // GET /employees/:id/profile
  router.get('/employees/:id/profile', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
    if (!canViewEmployeeProfile(req, emp)) {
      res.status(403).json({ error: 'You do not have permission to view this employee profile.' });
      return;
    }
    const allowDocs = canViewPiiForUser(req.authUser, emp.linked_user_id);
    const docsCount = allowDocs
      ? Number(
          (db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id) as { c: number } | undefined)?.c ?? 0
        )
      : 0;
    res.json({
      employee: sanitizeEmployeeRow(emp, req.authUser, docsCount),
      can_view_documents: allowDocs,
    });
  });

  // PUT /employees/:id/profile
  router.put('/employees/:id/profile', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const parsed = employeeProfileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid employee profile details.',
        issues: parsed.error.issues,
      });
      return;
    }

    const db = getDb();
    const existing = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!existing) { res.status(404).json({ error: 'Employee not found' }); return; }

    const data = parsed.data;
    const nextCode = data.employee_code ? data.employee_code.trim() : String(existing.employee_code || '');

    if (nextCode.toLowerCase() !== String(existing.employee_code || '').toLowerCase()) {
      const codeDup = db
        .prepare(`SELECT id FROM employees WHERE id != ? AND lower(trim(employee_code)) = lower(trim(?)) LIMIT 1`)
        .get(id, nextCode);
      if (codeDup) {
        res.status(409).json({ error: `Employee ID "${nextCode}" is already assigned to another employee.` });
        return;
      }
    }

    const cleanPhone = data.phone.trim();
    if (cleanPhone) {
      const dup = db
        .prepare(
          `SELECT employee_code FROM employees
           WHERE id != ? AND lower(trim(full_name)) = lower(trim(?)) AND trim(phone) = ? LIMIT 1`
        )
        .get(id, data.full_name, cleanPhone) as { employee_code?: string } | undefined;
      if (dup) {
        res.status(409).json({
          error: `Another employee with the same name and phone already exists (${String(dup.employee_code || '')}).`,
        });
        return;
      }
    }

    const nextStatus = data.employment_status;
    const nextIsActive = statusToIsActive(nextStatus, Number(existing.is_active ?? 1));
    const nextSalaryType = data.salary_type ?? String(existing.salary_type || 'Monthly');

    const prevComparable: Record<string, unknown> = {
      ...existing,
      employment_status: normalizeEmploymentStatus(existing.employment_status, existing.is_active),
    };
    const nextComparable: Record<string, unknown> = {
      employee_code: nextCode,
      full_name: data.full_name,
      father_name: data.father_name,
      phone: data.phone,
      email: data.email,
      cnic: data.cnic,
      date_of_birth: data.date_of_birth,
      address: data.address,
      joining_date: data.joining_date,
      designation: data.designation,
      department: data.department,
      monthly_salary: data.monthly_salary,
      salary_type: nextSalaryType,
      employment_status: nextStatus,
      emergency_contact: data.emergency_contact,
      notes: data.notes,
    };

    db.prepare(
      `UPDATE employees
       SET employee_code = ?,
           full_name = ?,
           father_name = ?,
           phone = ?,
           email = ?,
           cnic = ?,
           date_of_birth = ?,
           address = ?,
           joining_date = ?,
           designation = ?,
           department = ?,
           monthly_salary = ?,
           salary_type = ?,
           employment_status = ?,
           is_active = ?,
           emergency_contact = ?,
           notes = ?
       WHERE id = ?`
    ).run(
      nextCode,
      data.full_name,
      data.father_name,
      data.phone,
      data.email,
      data.cnic,
      data.date_of_birth,
      data.address,
      data.joining_date,
      data.designation,
      data.department,
      data.monthly_salary,
      nextSalaryType,
      nextStatus,
      nextIsActive,
      data.emergency_contact,
      data.notes,
      id
    );

    const diffs = diffProfileFields(prevComparable, nextComparable);
    const adminName = req.authUser?.username || 'system';
    if (diffs.length > 0) {
      writeEmployeeProfileLog(id, 'PROFILE_UPDATE', diffs, data.edit_reason || 'Profile updated', adminName);
      if (req.authUser) {
        const changedLabels = diffs.map((d) => d.label).join(', ');
        writeAuditLog(
          req.authUser,
          'UPDATE',
          'Employee',
          nextCode,
          `Updated profile for ${data.full_name} (${changedLabels})`
        );
      }
    }

    const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown>;
    const docsCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id) as { c: number } | undefined)?.c ?? 0
    );
    res.json({ employee: sanitizeEmployeeRow(updated, req.authUser, docsCount), changes: diffs });
  });

  // POST /employees/:id/photo
  router.post('/employees/:id/photo', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const parsed = employeePhotoUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid photo upload.' });
      return;
    }

    const verified = parseAndVerifyDataUrl(parsed.data.data_url, PHOTO_ALLOWED_MIMES, MAX_PHOTO_BYTES);
    if (!verified.ok) {
      res.status(400).json({ error: verified.error });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare(`SELECT id, employee_code, full_name, photo_mime FROM employees WHERE id = ?`)
      .get(id) as { id: number; employee_code: string; full_name: string; photo_mime?: string } | undefined;
    if (!existing) { res.status(404).json({ error: 'Employee not found' }); return; }

    const hadPhoto = Boolean(existing.photo_mime);
    db.prepare(
      `UPDATE employees
       SET photo_blob = ?, photo_mime = ?, photo_updated_at = datetime('now')
       WHERE id = ?`
    ).run(verified.buffer, verified.mime, id);

    const adminName = req.authUser?.username || 'system';
    writeEmployeeProfileLog(
      id,
      hadPhoto ? 'PHOTO_REPLACE' : 'PHOTO_UPLOAD',
      [{ field: 'photo', label: 'Profile Picture', old_value: hadPhoto ? 'Previous photo' : 'None', new_value: `Uploaded (${verified.mime}, ${Math.round(verified.size / 1024)} KB)` }],
      parsed.data.reason || (hadPhoto ? 'Profile picture changed' : 'Profile picture uploaded'),
      adminName
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'UPDATE',
        'Employee',
        existing.employee_code,
        `${hadPhoto ? 'Replaced' : 'Uploaded'} profile picture for ${existing.full_name}`
      );
    }

    const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown>;
    res.json({ employee: sanitizeEmployeeRow(updated, req.authUser) });
  });

  // DELETE /employees/:id/photo
  router.delete('/employees/:id/photo', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const db = getDb();
    const existing = db
      .prepare(`SELECT id, employee_code, full_name, photo_mime FROM employees WHERE id = ?`)
      .get(id) as { id: number; employee_code: string; full_name: string; photo_mime?: string } | undefined;
    if (!existing) { res.status(404).json({ error: 'Employee not found' }); return; }

    db.prepare(`UPDATE employees SET photo_blob = NULL, photo_mime = '', photo_updated_at = datetime('now') WHERE id = ?`).run(id);
    const adminName = req.authUser?.username || 'system';
    writeEmployeeProfileLog(
      id,
      'PHOTO_REMOVE',
      [{ field: 'photo', label: 'Profile Picture', old_value: existing.photo_mime || 'Photo', new_value: 'Removed' }],
      'Profile picture removed',
      adminName
    );
    if (req.authUser) {
      writeAuditLog(req.authUser, 'UPDATE', 'Employee', existing.employee_code, `Removed profile picture for ${existing.full_name}`);
    }

    const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown>;
    res.json({ employee: sanitizeEmployeeRow(updated, req.authUser) });
  });

  // GET /employees/:id/photo (binary serve with strict security headers)
  router.get('/employees/:id/photo', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const db = getDb();
    const row = db
      .prepare(`SELECT id, linked_user_id, photo_blob, photo_mime FROM employees WHERE id = ?`)
      .get(id) as { id: number; linked_user_id?: number | null; photo_blob?: Uint8Array | Buffer | null; photo_mime?: string } | undefined;
    if (!row) { res.status(404).json({ error: 'Employee not found' }); return; }
    if (!canViewEmployeeProfile(req, row as unknown as Record<string, unknown>)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    const mime = String(row.photo_mime || '').toLowerCase();
    if (!row.photo_blob || !PHOTO_ALLOWED_MIMES.has(mime)) {
      res.status(404).json({ error: 'No profile picture uploaded' });
      return;
    }
    const buf = Buffer.isBuffer(row.photo_blob) ? row.photo_blob : Buffer.from(row.photo_blob);
    res.setHeader('Content-Type', mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(buf);
  });

  // GET /employees/:id/documents (metadata only)
  router.get('/employees/:id/documents', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const db = getDb();
    const emp = db
      .prepare(`SELECT id, linked_user_id FROM employees WHERE id = ?`)
      .get(id) as { id: number; linked_user_id?: number | null } | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
    if (!canViewPiiForUser(req.authUser, emp.linked_user_id)) {
      res.status(403).json({ error: 'You do not have permission to access employee documents.' });
      return;
    }

    const docs = db
      .prepare(
        `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes, uploaded_by, created_at, updated_at
         FROM employee_documents
         WHERE employee_id = ?
         ORDER BY created_at DESC, id DESC`
      )
      .all(id);
    res.json({ documents: docs });
  });

  // POST /employees/:id/documents
  router.post('/employees/:id/documents', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const parsed = employeeDocumentUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid document details.' });
      return;
    }

    const verified = parseAndVerifyDataUrl(parsed.data.data_url, DOC_ALLOWED_MIMES, MAX_DOC_BYTES);
    if (!verified.ok) {
      res.status(400).json({ error: verified.error });
      return;
    }

    const db = getDb();
    const emp = db
      .prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`)
      .get(id) as { id: number; employee_code: string; full_name: string } | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const safeFileName = sanitizeDisplayFileName(parsed.data.file_name, `${parsed.data.doc_type.toLowerCase().replace(/\s+/g, '_')}`);
    const adminName = req.authUser?.username || 'system';
    const info = db
      .prepare(
        `INSERT INTO employee_documents (employee_id, doc_type, title, file_name, mime_type, file_size, file_blob, notes, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        parsed.data.doc_type,
        parsed.data.title,
        safeFileName,
        verified.mime,
        verified.size,
        verified.buffer,
        parsed.data.notes || '',
        adminName
      );

    const docId = Number(info.lastInsertRowid);
    writeEmployeeProfileLog(
      id,
      'DOCUMENT_UPLOAD',
      [{ field: 'document', label: parsed.data.doc_type, old_value: '—', new_value: `${parsed.data.title} (${safeFileName})` }],
      parsed.data.notes || 'Document uploaded',
      adminName
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'CREATE',
        'EmployeeDocument',
        `${emp.employee_code}-DOC-${docId}`,
        `Uploaded ${parsed.data.doc_type} "${parsed.data.title}" for ${emp.full_name}`
      );
    }

    const created = db
      .prepare(
        `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes, uploaded_by, created_at, updated_at
         FROM employee_documents WHERE id = ?`
      )
      .get(docId);
    res.status(201).json({ document: created });
  });

  // PUT /employees/:id/documents/:docId (replace file and/or edit metadata)
  router.put('/employees/:id/documents/:docId', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const docId = parseId(req.params.docId);
    if (!id || !docId) { res.status(400).json({ error: 'Invalid ID' }); return; }

    const parsed = employeeDocumentUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid document update.' });
      return;
    }

    const db = getDb();
    const emp = db
      .prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`)
      .get(id) as { id: number; employee_code: string; full_name: string } | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const existing = db
      .prepare(
        `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes
         FROM employee_documents WHERE id = ? AND employee_id = ?`
      )
      .get(docId, id) as
      | { id: number; employee_id: number; doc_type: string; title: string; file_name: string; mime_type: string; file_size: number; notes: string }
      | undefined;
    if (!existing) { res.status(404).json({ error: 'Document not found' }); return; }

    const nextType = parsed.data.doc_type ?? existing.doc_type;
    const nextTitle = parsed.data.title ?? existing.title;
    const nextNotes = parsed.data.notes !== undefined ? parsed.data.notes : existing.notes;
    const adminName = req.authUser?.username || 'system';

    if (parsed.data.data_url) {
      const verified = parseAndVerifyDataUrl(parsed.data.data_url, DOC_ALLOWED_MIMES, MAX_DOC_BYTES);
      if (!verified.ok) {
        res.status(400).json({ error: verified.error });
        return;
      }
      const nextFileName = sanitizeDisplayFileName(parsed.data.file_name || existing.file_name, 'document');
      db.prepare(
        `UPDATE employee_documents
         SET doc_type = ?, title = ?, file_name = ?, mime_type = ?, file_size = ?, file_blob = ?, notes = ?, uploaded_by = ?, updated_at = datetime('now')
         WHERE id = ? AND employee_id = ?`
      ).run(nextType, nextTitle, nextFileName, verified.mime, verified.size, verified.buffer, nextNotes, adminName, docId, id);

      writeEmployeeProfileLog(
        id,
        'DOCUMENT_REPLACE',
        [{ field: 'document', label: nextType, old_value: `${existing.title} (${existing.file_name})`, new_value: `${nextTitle} (${nextFileName})` }],
        nextNotes || 'Document replaced',
        adminName
      );
    } else {
      db.prepare(
        `UPDATE employee_documents
         SET doc_type = ?, title = ?, notes = ?, updated_at = datetime('now')
         WHERE id = ? AND employee_id = ?`
      ).run(nextType, nextTitle, nextNotes, docId, id);

      writeEmployeeProfileLog(
        id,
        'DOCUMENT_UPDATE',
        [{ field: 'document', label: nextType, old_value: existing.title, new_value: nextTitle }],
        nextNotes || 'Document details updated',
        adminName
      );
    }

    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'UPDATE',
        'EmployeeDocument',
        `${emp.employee_code}-DOC-${docId}`,
        `Updated ${nextType} "${nextTitle}" for ${emp.full_name}`
      );
    }

    const updated = db
      .prepare(
        `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes, uploaded_by, created_at, updated_at
         FROM employee_documents WHERE id = ?`
      )
      .get(docId);
    res.json({ document: updated });
  });

  // GET /employees/:id/documents/:docId/file (preview or download with strict headers)
  router.get('/employees/:id/documents/:docId/file', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const docId = parseId(req.params.docId);
    if (!id || !docId) { res.status(400).json({ error: 'Invalid ID' }); return; }

    const db = getDb();
    const emp = db
      .prepare(`SELECT id, linked_user_id FROM employees WHERE id = ?`)
      .get(id) as { id: number; linked_user_id?: number | null } | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
    if (!canViewPiiForUser(req.authUser, emp.linked_user_id)) {
      res.status(403).json({ error: 'You do not have permission to access this document.' });
      return;
    }

    const doc = db
      .prepare(`SELECT file_name, mime_type, file_blob FROM employee_documents WHERE id = ? AND employee_id = ?`)
      .get(docId, id) as { file_name: string; mime_type: string; file_blob: Uint8Array | Buffer } | undefined;
    if (!doc || !doc.file_blob) { res.status(404).json({ error: 'Document not found' }); return; }

    const mime = String(doc.mime_type || '').toLowerCase();
    const safeMime = DOC_ALLOWED_MIMES.has(mime) ? mime : 'application/octet-stream';
    const isDownload = req.query.download === '1' || req.query.download === 'true';
    const safeName = sanitizeDisplayFileName(doc.file_name, 'document');
    const buf = Buffer.isBuffer(doc.file_blob) ? doc.file_blob : Buffer.from(doc.file_blob);

    res.setHeader('Content-Type', safeMime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  });

  // DELETE /employees/:id/documents/:docId
  router.delete('/employees/:id/documents/:docId', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    const docId = parseId(req.params.docId);
    if (!id || !docId) { res.status(400).json({ error: 'Invalid ID' }); return; }

    const db = getDb();
    const emp = db
      .prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`)
      .get(id) as { id: number; employee_code: string; full_name: string } | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const existing = db
      .prepare(`SELECT id, doc_type, title, file_name FROM employee_documents WHERE id = ? AND employee_id = ?`)
      .get(docId, id) as { id: number; doc_type: string; title: string; file_name: string } | undefined;
    if (!existing) { res.status(404).json({ error: 'Document not found' }); return; }

    db.prepare(`DELETE FROM employee_documents WHERE id = ? AND employee_id = ?`).run(docId, id);
    const adminName = req.authUser?.username || 'system';
    writeEmployeeProfileLog(
      id,
      'DOCUMENT_DELETE',
      [{ field: 'document', label: existing.doc_type, old_value: `${existing.title} (${existing.file_name})`, new_value: 'Deleted' }],
      'Document removed',
      adminName
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'DELETE',
        'EmployeeDocument',
        `${emp.employee_code}-DOC-${docId}`,
        `Deleted ${existing.doc_type} "${existing.title}" for ${emp.full_name}`
      );
    }
    res.json({ ok: true });
  });
}
