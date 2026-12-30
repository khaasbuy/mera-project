import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import type { InvoiceSpecField } from '../types/erp';

interface InvoiceSpecFieldsEditorProps {
  fields: InvoiceSpecField[];
  legacyDescription?: string;
  onChangeFields: (next: InvoiceSpecField[]) => void;
  onChangeLegacyDescription?: (next: string) => void;
  defaultExpanded?: boolean;
  rowLabel?: string;
}

export function InvoiceSpecFieldsEditor({
  fields,
  legacyDescription = '',
  onChangeFields,
  onChangeLegacyDescription,
  defaultExpanded = false,
  rowLabel,
}: InvoiceSpecFieldsEditorProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  function updateField(index: number, patch: Partial<InvoiceSpecField>) {
    onChangeFields(fields.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  }

  function removeField(index: number) {
    onChangeFields(fields.filter((_, i) => i !== index));
  }

  function moveField(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= fields.length) return;
    const next = [...fields];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onChangeFields(next);
  }

  function addField() {
    setExpanded(true);
    onChangeFields([...fields, { label: '', value: '', source: 'custom' }]);
  }

  const filledCount = fields.filter((f) => f.label.trim() && f.value.trim()).length;

  return (
    <div className="rounded-md border border-slate-200 bg-slate-50/70">
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-slate-700 hover:text-[#1D4ED8] cursor-pointer min-w-0"
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown className="w-3.5 h-3.5 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0" />}
          <span className="truncate">
            Description Fields ({filledCount}
            {fields.length > filledCount ? ` / ${fields.length}` : ''})
          </span>
        </button>
        <button
          type="button"
          onClick={addField}
          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-[#1D4ED8] hover:bg-blue-50 rounded cursor-pointer shrink-0 transition-colors"
        >
          <Plus className="w-3 h-3" /> Add Field
        </button>
      </div>

      {!expanded && fields.length > 0 && (
        <div className="px-2.5 pb-1.5 text-[11px] text-slate-500 line-clamp-2 leading-snug">
          {fields
            .filter((f) => f.label.trim() && f.value.trim())
            .map((f) => `${f.label}: ${f.value}`)
            .join(' | ') || 'Empty fields — click to edit.'}
        </div>
      )}

      {!expanded && fields.length === 0 && legacyDescription && (
        <div className="px-2.5 pb-1.5 text-[11px] text-slate-500 line-clamp-2 leading-snug">
          {legacyDescription}
        </div>
      )}

      {expanded && (
        <div className="px-2.5 pb-2.5 pt-1 border-t border-slate-200 space-y-1.5 bg-white rounded-b-md">
          {fields.length === 0 ? (
            <div className="space-y-1.5">
              {onChangeLegacyDescription && (
                <input
                  type="text"
                  value={legacyDescription}
                  onChange={(e) => onChangeLegacyDescription(e.target.value)}
                  placeholder="Optional plain description or note (or click Add Field above)"
                  aria-label={rowLabel ? `Description for ${rowLabel}` : 'Description'}
                  className="w-full px-2.5 py-1.5 text-[11.5px] text-slate-700 bg-slate-50 border border-slate-200 rounded focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
                />
              )}
              <p className="text-[11px] text-slate-400">
                No structured fields yet. Click <strong>Add Field</strong> to add custom label/value specifications.
              </p>
            </div>
          ) : (
            fields.map((field, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 sm:grid-cols-[minmax(120px,34%)_1fr_auto] gap-1.5 items-start p-1.5 rounded border border-slate-200 bg-slate-50/50"
              >
                <div className="flex items-center gap-1 min-w-0">
                  <input
                    type="text"
                    value={field.label}
                    onChange={(e) => updateField(idx, { label: e.target.value })}
                    placeholder="Field name (e.g. GSM)"
                    aria-label={`Field label ${idx + 1}${rowLabel ? ` for ${rowLabel}` : ''}`}
                    className="w-full px-2 py-1 text-[11.5px] font-medium text-slate-800 bg-white border border-slate-200 rounded focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <input
                  type="text"
                  value={field.value}
                  onChange={(e) => updateField(idx, { value: e.target.value })}
                  placeholder="Value (e.g. 300 GSM Art Card)"
                  aria-label={`Field value ${idx + 1}${rowLabel ? ` for ${rowLabel}` : ''}`}
                  className="w-full px-2 py-1 text-[11.5px] text-slate-700 bg-white border border-slate-200 rounded focus:outline-none focus:border-[#1D4ED8]"
                />
                <div className="flex items-center gap-0.5 justify-end shrink-0">
                  <span
                    className={`text-[10px] font-medium px-1.5 py-0.5 rounded mr-0.5 select-none ${
                      field.source === 'custom'
                        ? 'text-blue-700 bg-blue-50'
                        : 'text-slate-500 bg-slate-100'
                    }`}
                    title={field.source === 'custom' ? 'Added manually in invoice' : 'Imported from Job Order'}
                  >
                    {field.source === 'custom' ? 'Custom' : 'JO'}
                  </span>
                  <button
                    type="button"
                    onClick={() => moveField(idx, -1)}
                    disabled={idx === 0}
                    title="Move field up"
                    aria-label={`Move field ${idx + 1} up`}
                    className="p-1 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveField(idx, 1)}
                    disabled={idx === fields.length - 1}
                    title="Move field down"
                    aria-label={`Move field ${idx + 1} down`}
                    className="p-1 rounded text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeField(idx)}
                    title="Delete field"
                    aria-label={`Delete field ${idx + 1}`}
                    className="p-1 rounded text-rose-600 hover:bg-rose-50 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
