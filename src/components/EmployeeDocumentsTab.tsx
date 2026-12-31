import { useEffect, useRef, useState } from 'react';
import { Download, Eye, FileImage, FileText, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api';
import { formatFileSize, prepareDocumentDataUrl } from '../lib/employeeImage';
import { Dialog } from './ui/Dialog';
import { ConfirmDialog } from './ui/ConfirmDialog';
import type { EmployeeDocType, EmployeeDocument } from '../types/erp';

const DOC_TYPES: EmployeeDocType[] = ['CNIC', 'Photo', 'Appointment Letter', 'Other'];

interface EmployeeDocumentsTabProps {
  employeeId: number;
  employeeName: string;
  canManage: boolean;
  onDocumentsChange?: (count: number) => void;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

export function EmployeeDocumentsTab({
  employeeId,
  employeeName,
  canManage,
  onDocumentsChange,
  onNotify,
}: EmployeeDocumentsTabProps) {
  const [docs, setDocs] = useState<EmployeeDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filterType, setFilterType] = useState<'All' | EmployeeDocType>('All');

  // Upload / Replace modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [replacingDoc, setReplacingDoc] = useState<EmployeeDocument | null>(null);
  const [docType, setDocType] = useState<EmployeeDocType>('CNIC');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Preview modal state
  const [previewDoc, setPreviewDoc] = useState<EmployeeDocument | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);

  // Delete confirmation state
  const [deleteTarget, setDeleteTarget] = useState<EmployeeDocument | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function loadDocs() {
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch<{ documents: EmployeeDocument[] }>(`/api/employees/${employeeId}/documents`);
      setDocs(data.documents || []);
      onDocumentsChange?.((data.documents || []).length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load documents.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDocs();
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId]);

  function openUploadModal() {
    setReplacingDoc(null);
    setDocType('CNIC');
    setTitle('');
    setNotes('');
    setSelectedFile(null);
    setFormError('');
    setModalOpen(true);
  }

  function openReplaceModal(doc: EmployeeDocument) {
    setReplacingDoc(doc);
    setDocType(doc.doc_type);
    setTitle(doc.title);
    setNotes(doc.notes || '');
    setSelectedFile(null);
    setFormError('');
    setModalOpen(true);
  }

  async function handleSaveDocument(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    if (!title.trim()) {
      setFormError('Please enter a document title.');
      return;
    }
    if (!replacingDoc && !selectedFile) {
      setFormError('Please select a file to upload.');
      return;
    }

    setSaving(true);
    try {
      if (replacingDoc) {
        const payload: Record<string, string> = {
          doc_type: docType,
          title: title.trim(),
          notes: notes.trim(),
        };
        if (selectedFile) {
          payload.data_url = await prepareDocumentDataUrl(selectedFile);
          payload.file_name = selectedFile.name;
        }
        await apiFetch(`/api/employees/${employeeId}/documents/${replacingDoc.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify?.('success', 'Document updated successfully.');
      } else {
        const dataUrl = await prepareDocumentDataUrl(selectedFile!);
        await apiFetch(`/api/employees/${employeeId}/documents`, {
          method: 'POST',
          body: JSON.stringify({
            doc_type: docType,
            title: title.trim(),
            file_name: selectedFile!.name,
            data_url: dataUrl,
            notes: notes.trim(),
          }),
        });
        onNotify?.('success', 'Document uploaded successfully.');
      }
      setModalOpen(false);
      await loadDocs();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save document.');
    } finally {
      setSaving(false);
    }
  }

  async function fetchDocumentBlob(doc: EmployeeDocument, download = false): Promise<Blob> {
    const token = getAuthToken();
    const res = await fetch(
      `/api/employees/${employeeId}/documents/${doc.id}/file${download ? '?download=1' : ''}`,
      {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }
    );
    if (!res.ok) {
      let msg = 'Could not load document file.';
      try {
        const err = await res.json();
        if (err?.error) msg = err.error;
      } catch {
        // ignore JSON parse failure on binary response
      }
      throw new Error(msg);
    }
    return res.blob();
  }

  async function handlePreview(doc: EmployeeDocument) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl('');
    setPreviewDoc(doc);
    setPreviewLoading(true);
    try {
      const blob = await fetchDocumentBlob(doc, false);
      setPreviewUrl(URL.createObjectURL(blob));
    } catch (err) {
      setPreviewDoc(null);
      onNotify?.('error', err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setPreviewLoading(false);
    }
  }

  function closePreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl('');
    setPreviewDoc(null);
  }

  async function handleDownload(doc: EmployeeDocument) {
    try {
      const blob = await fetchDocumentBlob(doc, true);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.file_name || `${doc.title}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : 'Download failed.');
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/employees/${employeeId}/documents/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      onNotify?.('success', 'Document deleted.');
      setDeleteTarget(null);
      await loadDocs();
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setDeleting(false);
    }
  }

  const filtered = filterType === 'All' ? docs : docs.filter((d) => d.doc_type === filterType);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['All', ...DOC_TYPES] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilterType(t)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition cursor-pointer ${
                filterType === t
                  ? 'bg-[#1B365D] text-white border-[#1B365D] dark:bg-sky-600 dark:border-sky-600'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-800'
              }`}
            >
              {t}
              {t === 'All' ? ` (${docs.length})` : ` (${docs.filter((d) => d.doc_type === t).length})`}
            </button>
          ))}
        </div>

        {canManage && (
          <button
            type="button"
            onClick={openUploadModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[#1B365D] text-white hover:bg-[#142a49] dark:bg-sky-600 dark:hover:bg-sky-500 transition cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            Upload Document
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/30 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
          Loading documents...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 py-12 px-4 text-center">
          <FileText className="h-8 w-8 mx-auto text-slate-400 mb-2" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No documents uploaded yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Store CNIC copy, employee photo, appointment letter, or other records securely (JPG, PNG, WEBP, PDF up to 10 MB).
          </p>
          {canManage && (
            <button
              type="button"
              onClick={openUploadModal}
              className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[#1B365D] text-white hover:bg-[#142a49] dark:bg-sky-600 dark:hover:bg-sky-500 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload First Document
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filtered.map((doc) => {
            const isPdf = doc.mime_type === 'application/pdf';
            return (
              <div
                key={doc.id}
                className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900/70 p-4 flex flex-col justify-between gap-3"
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`h-10 w-10 rounded-lg shrink-0 flex items-center justify-center ${
                      isPdf
                        ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-300'
                        : 'bg-sky-50 text-sky-600 dark:bg-sky-950/50 dark:text-sky-300'
                    }`}
                  >
                    {isPdf ? <FileText className="h-5 w-5" /> : <FileImage className="h-5 w-5" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 mb-1">
                      {doc.doc_type}
                    </span>
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {doc.title}
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {doc.file_name} · {formatFileSize(doc.file_size)}
                    </p>
                    {doc.notes && (
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 line-clamp-2">
                        {doc.notes}
                      </p>
                    )}
                    <p className="text-[11px] text-slate-400 mt-1.5">
                      By {doc.uploaded_by} · {String(doc.updated_at || doc.created_at).slice(0, 10)}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => void handlePreview(doc)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownload(doc)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                  {canManage && (
                    <>
                      <button
                        type="button"
                        onClick={() => openReplaceModal(doc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-sky-200 text-sky-700 hover:bg-sky-50 dark:border-sky-800/60 dark:text-sky-300 dark:hover:bg-sky-950/40 cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Replace
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(doc)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-800/60 dark:text-rose-300 dark:hover:bg-rose-950/40 ml-auto cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Upload / Replace Modal */}
      <Dialog
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title={replacingDoc ? `Replace Document — ${employeeName}` : `Upload Document — ${employeeName}`}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={(e) => void handleSaveDocument(e)} className="space-y-4">
          {formError && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/30 dark:text-rose-300">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Document Type
              </label>
              <select
                value={docType}
                onChange={(e) => setDocType(e.target.value as EmployeeDocType)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
              >
                {DOC_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Document Title *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. CNIC Front & Back"
                className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {replacingDoc ? 'New File (optional — leave empty to update details only)' : 'Select File (JPG, PNG, WEBP, or PDF — max 10 MB) *'}
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="block w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-slate-100 file:text-slate-700 hover:file:bg-slate-200 dark:file:bg-slate-800 dark:file:text-slate-200"
            />
            {selectedFile && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 mt-1">
                Selected: {selectedFile.name} ({formatFileSize(selectedFile.size)})
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Notes
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder="Optional reference notes..."
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[#1B365D] text-white hover:bg-[#142a49] dark:bg-sky-600 dark:hover:bg-sky-500 disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'Saving...' : replacingDoc ? 'Save Changes' : 'Upload Document'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
          <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 dark:border-slate-700">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  {previewDoc.title}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {previewDoc.doc_type} · {previewDoc.file_name}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownload(previewDoc)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={closePreview}
                  className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Close preview"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 dark:bg-slate-950 p-4 flex items-center justify-center min-h-[420px]">
              {previewLoading ? (
                <div className="text-sm text-slate-500 dark:text-slate-400">Loading preview...</div>
              ) : previewDoc.mime_type === 'application/pdf' ? (
                <iframe
                  src={previewUrl}
                  title={previewDoc.title}
                  className="w-full h-[70vh] rounded border border-slate-300 dark:border-slate-700 bg-white"
                />
              ) : (
                <img
                  src={previewUrl}
                  alt={previewDoc.title}
                  className="max-w-full max-h-[72vh] object-contain rounded shadow-sm"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirm */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Document"
        message={
          deleteTarget
            ? `Permanently delete "${deleteTarget.title}" (${deleteTarget.file_name})? This action is recorded in the employee history.`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        loading={deleting}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
