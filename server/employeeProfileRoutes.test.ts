import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOC_ALLOWED_MIMES,
  PHOTO_ALLOWED_MIMES,
  diffProfileFields,
  parseAndVerifyDataUrl,
  sanitizeDisplayFileName,
  sanitizeEmployeeRow,
  statusToIsActive,
} from './employeeProfileRoutes';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PDF_BASE64 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF').toString('base64');

describe('employeeProfileRoutes security helpers', () => {
  it('accepts valid PNG photo with matching magic bytes', () => {
    const res = parseAndVerifyDataUrl(`data:image/png;base64,${TINY_PNG_BASE64}`, PHOTO_ALLOWED_MIMES, 5 * 1024 * 1024);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.mime, 'image/png');
      assert.ok(res.size > 0);
    }
  });

  it('rejects disguised non-image payload claiming to be PNG', () => {
    const fakePng = Buffer.from('<script>alert(1)</script>').toString('base64');
    const res = parseAndVerifyDataUrl(`data:image/png;base64,${fakePng}`, PHOTO_ALLOWED_MIMES, 5 * 1024 * 1024);
    assert.equal(res.ok, false);
  });

  it('rejects PDF when only photo formats are allowed, accepts for documents', () => {
    const pdfUrl = `data:application/pdf;base64,${TINY_PDF_BASE64}`;
    assert.equal(parseAndVerifyDataUrl(pdfUrl, PHOTO_ALLOWED_MIMES, 5 * 1024 * 1024).ok, false);
    const docRes = parseAndVerifyDataUrl(pdfUrl, DOC_ALLOWED_MIMES, 10 * 1024 * 1024);
    assert.equal(docRes.ok, true);
    if (docRes.ok) assert.equal(docRes.mime, 'application/pdf');
  });

  it('rejects files exceeding max size', () => {
    const res = parseAndVerifyDataUrl(`data:image/png;base64,${TINY_PNG_BASE64}`, PHOTO_ALLOWED_MIMES, 10);
    assert.equal(res.ok, false);
  });

  it('sanitizes dangerous characters and path traversal in filenames', () => {
    assert.equal(sanitizeDisplayFileName('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeDisplayFileName('cnic"copy\r\n.pdf'), 'cnic_copy__.pdf');
  });

  it('syncs employment status to is_active safely without deleting history', () => {
    assert.equal(statusToIsActive('Active'), 1);
    assert.equal(statusToIsActive('On Leave'), 1);
    assert.equal(statusToIsActive('Inactive'), 0);
    assert.equal(statusToIsActive('Resigned'), 0);
    assert.equal(statusToIsActive('Terminated'), 0);
  });

  it('masks sensitive PII and salary for unauthorized users while allowing admins and linked self', () => {
    const raw = {
      id: 7,
      employee_code: 'EMP-007',
      full_name: 'Ali Khan',
      father_name: 'Tariq Khan',
      email: 'ali@example.com',
      cnic: '35202-1234567-1',
      date_of_birth: '1992-05-10',
      address: 'Lahore',
      emergency_contact: '0300-1112223',
      monthly_salary: 85000,
      linked_user_id: 42,
      is_active: 1,
      employment_status: 'Active',
      photo_blob: Buffer.from(TINY_PNG_BASE64, 'base64'),
      photo_mime: 'image/png',
    };

    const viewer = sanitizeEmployeeRow(raw, {
      id: 99,
      username: 'viewer',
      role_name: 'Operator',
      permissions: ['attendance.manage'],
    });
    assert.equal(viewer.cnic, '');
    assert.equal(viewer.email, '');
    assert.equal(viewer.father_name, '');
    assert.equal(viewer.monthly_salary, 0);
    assert.equal(viewer.pii_restricted, true);
    assert.equal(viewer.salary_restricted, true);
    assert.equal('photo_blob' in viewer, false);
    assert.equal(viewer.has_photo, true);

    const self = sanitizeEmployeeRow(raw, {
      id: 42,
      username: 'ali',
      role_name: 'Employee',
      permissions: [],
    });
    assert.equal(self.cnic, '35202-1234567-1');
    assert.equal(self.monthly_salary, 85000);
    assert.equal(self.pii_restricted, false);
    assert.equal(self.salary_restricted, false);

    const admin = sanitizeEmployeeRow(raw, {
      id: 1,
      username: 'admin',
      role_name: 'Administrator',
      permissions: [],
    });
    assert.equal(admin.email, 'ali@example.com');
    assert.equal(admin.monthly_salary, 85000);
    assert.equal(admin.pii_restricted, false);
  });

  it('tracks field-level diffs for profile edit history', () => {
    const diffs = diffProfileFields(
      { full_name: 'Ali', monthly_salary: 50000, employment_status: 'Active' },
      { full_name: 'Ali Raza', monthly_salary: 60000, employment_status: 'On Leave' }
    );
    assert.equal(diffs.length, 3);
    assert.equal(diffs[0].field, 'full_name');
    assert.equal(diffs[1].field, 'monthly_salary');
    assert.equal(diffs[2].field, 'employment_status');
  });
});
