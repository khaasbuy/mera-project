import type { EmploymentStatus } from '../types/erp';

export const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
export const ALLOWED_PHOTO_EXT = /\.(jpe?g|png|webp)$/i;
export const MAX_PHOTO_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_DOC_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
export const ALLOWED_DOC_EXT = /\.(jpe?g|png|webp|pdf)$/i;
export const MAX_DOC_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export const EMPLOYMENT_STATUS_OPTIONS: EmploymentStatus[] = [
  'Active',
  'Inactive',
  'On Leave',
  'Resigned',
  'Terminated',
];

export function getEmploymentStatusClasses(status?: EmploymentStatus | string): string {
  switch (status) {
    case 'Active':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60';
    case 'On Leave':
      return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60';
    case 'Inactive':
      return 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800/70 dark:text-slate-300 dark:border-slate-700';
    case 'Resigned':
      return 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800/60';
    case 'Terminated':
      return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/60';
    default:
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60';
  }
}

export function getEmployeeInitials(name?: string | null): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'EM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export function formatFileSize(bytes?: number): string {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

export function validatePhotoFile(file: File): string | null {
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_PHOTO_TYPES.includes(mime) && !ALLOWED_PHOTO_EXT.test(file.name)) {
    return 'Please select a JPG, JPEG, PNG, or WEBP image file.';
  }
  if (file.size > MAX_PHOTO_FILE_BYTES) {
    return 'Profile picture must be 5 MB or smaller.';
  }
  return null;
}

export function validateDocumentFile(file: File): string | null {
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_DOC_TYPES.includes(mime) && !ALLOWED_DOC_EXT.test(file.name)) {
    return 'Only JPG, JPEG, PNG, WEBP, and PDF files are allowed.';
  }
  if (file.size > MAX_DOC_FILE_BYTES) {
    return 'Document size must be 10 MB or smaller.';
  }
  return null;
}

/**
 * Resize an employee profile photo client-side to a crisp <= maxDim square-bounded image
 * so thumbnails load instantaneously inside lists, profiles, PDF slips, and backups.
 */
export async function prepareProfilePhotoDataUrl(file: File, maxDim = 400): Promise<string> {
  const err = validatePhotoFile(file);
  if (err) throw new Error(err);

  const rawUrl = await readFileAsDataUrl(file);
  if (!rawUrl) throw new Error('Could not read the selected image.');

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(rawUrl);
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const mime = (file.type || '').toLowerCase();
        const outMime = mime === 'image/png' ? 'image/png' : mime === 'image/webp' ? 'image/webp' : 'image/jpeg';
        const resized = canvas.toDataURL(outMime, outMime === 'image/png' ? undefined : 0.88);
        resolve(resized || rawUrl);
      } catch {
        resolve(rawUrl);
      }
    };
    img.onerror = () => reject(new Error('The selected file is not a valid image.'));
    img.src = rawUrl;
  });
}

export async function prepareDocumentDataUrl(file: File): Promise<string> {
  const err = validateDocumentFile(file);
  if (err) throw new Error(err);
  const raw = await readFileAsDataUrl(file);
  if (!raw) throw new Error('Could not read the selected document.');
  return raw;
}
