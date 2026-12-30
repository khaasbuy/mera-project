import * as XLSX from 'xlsx';

export interface BulkActionResult {
  updated?: number;
  deleted?: number;
  deletedIds?: number[];
  skipped?: Array<{ id: number; label: string; reason: string }>;
}

export function exportRowsToExcel(
  rows: Array<Record<string, string | number | boolean | null | undefined>>,
  sheetName: string,
  baseFilename: string
): void {
  const safeSheet = sheetName.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Selected';
  const safeBase = baseFilename.replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `${safeBase || 'Export'}_${stamp}.xlsx`;

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, safeSheet);

  const keys = rows.length > 0 ? Object.keys(rows[0]) : [];
  worksheet['!cols'] = keys.map((k) => {
    let maxLen = k.length;
    for (const r of rows) {
      const val = r[k] == null ? '' : String(r[k]);
      if (val.length > maxLen) maxLen = val.length;
    }
    return { wch: Math.min(48, Math.max(12, maxLen + 2)) };
  });

  XLSX.writeFile(workbook, filename);
}

export function summarizeBulkResult(
  verb: 'updated' | 'deleted',
  res: BulkActionResult,
  itemLabel: string
): { message: string; tone: 'success' | 'info' } {
  const count = verb === 'updated' ? Number(res.updated ?? 0) : Number(res.deleted ?? 0);
  const skipped = res.skipped || [];
  if (skipped.length === 0) {
    return {
      message: `${count} ${itemLabel} ${verb} successfully.`,
      tone: 'success',
    };
  }
  const preview = skipped
    .slice(0, 2)
    .map((s) => `${s.label}: ${s.reason}`)
    .join(' · ');
  return {
    message: `${count} ${verb}, ${skipped.length} protected/skipped (${preview}${skipped.length > 2 ? '…' : ''}).`,
    tone: count > 0 ? 'info' : 'info',
  };
}
