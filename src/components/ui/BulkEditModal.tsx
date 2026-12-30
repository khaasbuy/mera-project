import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, Info } from 'lucide-react';
import { Dialog } from './Dialog';

export interface BulkFieldOption {
  value: string;
  label: string;
}

export interface BulkEditFieldConfig {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'select' | 'textarea' | 'status-toggle';
  placeholder?: string;
  helperText?: string;
  options?: BulkFieldOption[];
  allowEmpty?: boolean;
  supportsAppendMode?: boolean;
  min?: number;
  step?: string;
  sensitive?: boolean;
}

export interface BulkEditModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  selectedCount: number;
  itemLabel: string;
  fields: BulkEditFieldConfig[];
  onApply: (updates: Record<string, string | number | null>) => Promise<void>;
  warningNote?: string;
}

export function BulkEditModal({
  open,
  onClose,
  title,
  selectedCount,
  itemLabel,
  fields,
  onApply,
  warningNote,
}: BulkEditModalProps) {
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [notesMode, setNotesMode] = useState<Record<string, 'replace' | 'append'>>({});
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const initEnabled: Record<string, boolean> = {};
    const initValues: Record<string, string> = {};
    const initModes: Record<string, 'replace' | 'append'> = {};
    for (const f of fields) {
      initEnabled[f.key] = false;
      if (f.type === 'select' && f.options && f.options.length > 0 && !f.allowEmpty) {
        initValues[f.key] = f.options[0].value;
      } else if (f.type === 'status-toggle') {
        initValues[f.key] = '1';
      } else {
        initValues[f.key] = '';
      }
      if (f.supportsAppendMode) {
        initModes[f.key] = 'append';
      }
    }
    setEnabled(initEnabled);
    setValues(initValues);
    setNotesMode(initModes);
    setStep('edit');
    setSaving(false);
    setError('');
  }, [open, fields]);

  const activeFields = useMemo(
    () => fields.filter((f) => enabled[f.key]),
    [fields, enabled]
  );

  const hasSensitive = useMemo(
    () => activeFields.some((f) => f.sensitive),
    [activeFields]
  );

  function buildPayload(): { payload: Record<string, string | number | null>; validationError?: string } {
    const payload: Record<string, string | number | null> = {};
    if (activeFields.length === 0) {
      return { payload, validationError: 'Check at least one field to update.' };
    }

    for (const f of activeFields) {
      const raw = values[f.key] ?? '';
      if (f.type === 'number') {
        if (raw.trim() === '') {
          return { payload, validationError: `Enter a value for "${f.label}".` };
        }
        const num = Number(raw);
        if (!Number.isFinite(num) || (f.min !== undefined && num < f.min)) {
          return { payload, validationError: `Enter a valid number for "${f.label}".` };
        }
        payload[f.key] = num;
      } else if (f.type === 'status-toggle') {
        payload[f.key] = Number(raw === '1' ? 1 : 0);
      } else if (f.type === 'date') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
          return { payload, validationError: `Choose a valid date for "${f.label}".` };
        }
        payload[f.key] = raw.trim();
      } else if (f.type === 'select') {
        if (!raw && !f.allowEmpty) {
          return { payload, validationError: `Select a value for "${f.label}".` };
        }
        if (raw === '__NULL__') {
          payload[f.key] = null;
        } else if (f.key.endsWith('_id')) {
          payload[f.key] = raw ? Number(raw) : null;
        } else {
          payload[f.key] = raw;
        }
      } else {
        const trimmed = raw.trim();
        if (!trimmed && !f.allowEmpty) {
          return { payload, validationError: `Enter a value for "${f.label}".` };
        }
        payload[f.key] = trimmed;
        if (f.supportsAppendMode) {
          payload[`${f.key}_mode`] = notesMode[f.key] || 'append';
        }
      }
    }
    return { payload };
  }

  function formatDisplayValue(f: BulkEditFieldConfig): string {
    const raw = values[f.key] ?? '';
    if (f.type === 'status-toggle') return raw === '1' ? 'Active' : 'Inactive';
    if (f.type === 'select') {
      const opt = f.options?.find((o) => o.value === raw);
      return opt ? opt.label : raw === '__NULL__' ? 'None / Unassigned' : raw || '(Empty)';
    }
    if (!raw.trim()) return '(Empty / Clear)';
    if (f.supportsAppendMode) {
      return `${notesMode[f.key] === 'append' ? 'Append: ' : 'Replace with: '}"${raw.trim()}"`;
    }
    return raw.trim();
  }

  function handleReview() {
    setError('');
    const { validationError } = buildPayload();
    if (validationError) {
      setError(validationError);
      return;
    }
    setStep('confirm');
  }

  async function handleConfirmSubmit() {
    setError('');
    const { payload, validationError } = buildPayload();
    if (validationError) {
      setError(validationError);
      setStep('edit');
      return;
    }
    setSaving(true);
    try {
      await onApply(payload);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk update failed.');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={saving ? () => {} : onClose}
      title={step === 'edit' ? title : 'Confirm Bulk Changes'}
      description={`Applying changes to ${selectedCount} selected ${itemLabel} in one atomic transaction.`}
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        {error && (
          <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-[13px] text-rose-700 dark:text-rose-300">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {step === 'edit' ? (
          <>
            <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-lg bg-blue-50 dark:bg-blue-500/15 border border-blue-200/80 dark:border-blue-500/30 text-[12.5px] text-[#1E3A8A] dark:text-blue-200">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#1D4ED8] dark:text-blue-400" />
              <span>
                Only fields you check below will be modified. All other existing record details stay completely untouched.
              </span>
            </div>

            {warningNote && (
              <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-[12.5px] text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{warningNote}</span>
              </div>
            )}

            <div className="space-y-3">
              {fields.map((f) => {
                const isOn = Boolean(enabled[f.key]);
                return (
                  <div
                    key={f.key}
                    className={`rounded-xl border p-3.5 transition-colors ${
                      isOn
                        ? 'border-[#1D4ED8]/50 bg-blue-50/35 dark:bg-blue-500/10 dark:border-blue-500/40'
                        : 'border-slate-200 dark:border-[#223559] bg-slate-50/50 dark:bg-[#13203B]'
                    }`}
                  >
                    <label className="flex items-center gap-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isOn}
                        onChange={(e) => {
                          setEnabled((prev) => ({ ...prev, [f.key]: e.target.checked }));
                          setError('');
                        }}
                        className="w-4 h-4 rounded accent-[#1D4ED8] cursor-pointer"
                      />
                      <span className="text-[13px] font-semibold text-[#1E293B] dark:text-slate-100">
                        Update {f.label}
                      </span>
                      {f.sensitive && (
                        <span className="ml-auto text-[11px] font-medium text-amber-700 dark:text-amber-400">
                          Protected check
                        </span>
                      )}
                    </label>

                    {isOn && (
                      <div className="mt-2.5 pl-6.5 space-y-2">
                        {f.type === 'select' ? (
                          <select
                            value={values[f.key] ?? ''}
                            onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                            className="w-full px-3 py-2 text-[13px] bg-white dark:bg-[#0D172B] border border-slate-300 dark:border-[#2E4673] rounded-lg text-[#1E293B] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                          >
                            {f.allowEmpty && <option value="">Select or leave blank...</option>}
                            {(f.options || []).map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : f.type === 'status-toggle' ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setValues((prev) => ({ ...prev, [f.key]: '1' }))}
                              className={`flex-1 px-3 py-2 text-[13px] font-semibold rounded-lg border cursor-pointer transition-colors ${
                                values[f.key] === '1'
                                  ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                                  : 'bg-white dark:bg-[#0D172B] border-slate-200 dark:border-[#2E4673] text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              Active
                            </button>
                            <button
                              type="button"
                              onClick={() => setValues((prev) => ({ ...prev, [f.key]: '0' }))}
                              className={`flex-1 px-3 py-2 text-[13px] font-semibold rounded-lg border cursor-pointer transition-colors ${
                                values[f.key] === '0'
                                  ? 'bg-[#172554] border-[#172554] text-white'
                                  : 'bg-white dark:bg-[#0D172B] border-slate-200 dark:border-[#2E4673] text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              Inactive
                            </button>
                          </div>
                        ) : f.type === 'textarea' ? (
                          <>
                            {f.supportsAppendMode && (
                              <div className="flex items-center gap-3 text-[12px] text-slate-600 dark:text-slate-300">
                                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="radio"
                                    name={`mode-${f.key}`}
                                    checked={(notesMode[f.key] || 'append') === 'append'}
                                    onChange={() => setNotesMode((prev) => ({ ...prev, [f.key]: 'append' }))}
                                    className="accent-[#1D4ED8]"
                                  />
                                  Append to existing
                                </label>
                                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                  <input
                                    type="radio"
                                    name={`mode-${f.key}`}
                                    checked={notesMode[f.key] === 'replace'}
                                    onChange={() => setNotesMode((prev) => ({ ...prev, [f.key]: 'replace' }))}
                                    className="accent-[#1D4ED8]"
                                  />
                                  Replace existing
                                </label>
                              </div>
                            )}
                            <textarea
                              rows={2}
                              value={values[f.key] ?? ''}
                              placeholder={f.placeholder}
                              onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                              className="w-full px-3 py-2 text-[13px] bg-white dark:bg-[#0D172B] border border-slate-300 dark:border-[#2E4673] rounded-lg text-[#1E293B] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                            />
                          </>
                        ) : (
                          <input
                            type={f.type}
                            min={f.min}
                            step={f.step}
                            value={values[f.key] ?? ''}
                            placeholder={f.placeholder}
                            onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                            className="w-full px-3 py-2 text-[13px] bg-white dark:bg-[#0D172B] border border-slate-300 dark:border-[#2E4673] rounded-lg text-[#1E293B] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                          />
                        )}
                        {f.helperText && (
                          <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                            {f.helperText}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-[#223559]">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1B2D4E] rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={activeFields.length === 0}
                onClick={handleReview}
                className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg transition-colors cursor-pointer"
              >
                Review Summary ({activeFields.length} field{activeFields.length === 1 ? '' : 's'})
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="rounded-xl border border-slate-200 dark:border-[#223559] overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#13203B] border-b border-slate-200 dark:border-[#223559] text-[12.5px] font-semibold text-[#1E293B] dark:text-slate-100">
                Change Summary — {selectedCount} {itemLabel}
              </div>
              <div className="divide-y divide-slate-100 dark:divide-[#1C2E52]">
                {activeFields.map((f) => (
                  <div key={f.key} className="px-4 py-3 flex items-start justify-between gap-4 text-[13px]">
                    <span className="font-medium text-slate-600 dark:text-slate-400 shrink-0">
                      {f.label}
                    </span>
                    <span className="font-semibold text-[#1E293B] dark:text-slate-100 text-right break-words">
                      {formatDisplayValue(f)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {hasSensitive && (
              <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-[12.5px] text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Records with protected financial or payment links will be safely skipped and reported after applying.
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-[#223559]">
              <button
                type="button"
                disabled={saving}
                onClick={() => setStep('edit')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1B2D4E] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={onClose}
                  className="px-4 py-2 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1B2D4E] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleConfirmSubmit}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {saving ? 'Applying...' : `Apply to ${selectedCount} Record${selectedCount === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
