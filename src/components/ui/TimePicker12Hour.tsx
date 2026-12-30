import { X } from 'lucide-react';
import { from12HourParts, to12HourParts } from '../../lib/attendanceMath';

const HOURS_12 = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

interface TimePicker12HourProps {
  value: string; // Stored in 24-hour HH:MM format (or '')
  onChange: (value24: string) => void;
  disabled?: boolean;
  allowClear?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  id?: string;
  defaultHour?: string;
  defaultMinute?: string;
  defaultPeriod?: 'AM' | 'PM';
}

export function TimePicker12Hour({
  value,
  onChange,
  disabled = false,
  allowClear = false,
  compact = false,
  ariaLabel = 'Time',
  id,
  defaultHour = '09',
  defaultMinute = '00',
  defaultPeriod = 'AM',
}: TimePicker12HourProps) {
  const parts = to12HourParts(value);
  const hour = parts?.hour || '';
  const minute = parts?.minute || '';
  const period: 'AM' | 'PM' = parts?.period || defaultPeriod;

  function emit(nextHour: string, nextMinute: string, nextPeriod: 'AM' | 'PM') {
    if (!nextHour && !nextMinute) {
      onChange('');
      return;
    }
    const h = nextHour || defaultHour;
    const m = nextMinute || defaultMinute;
    const next24 = from12HourParts(h, m, nextPeriod);
    onChange(next24);
  }

  const selectClass = compact
    ? 'px-1.5 py-1 text-[12px] font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-md text-[#1E293B] dark:text-white focus:outline-none focus:border-[#1D4ED8] disabled:opacity-40'
    : 'px-2.5 py-2 text-[13px] font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg text-[#1E293B] dark:text-white focus:outline-none focus:border-[#1D4ED8] disabled:opacity-40';

  return (
    <div id={id} className="inline-flex items-center gap-1 flex-wrap" role="group" aria-label={ariaLabel}>
      <select
        aria-label={`${ariaLabel} hour`}
        disabled={disabled}
        value={hour}
        onChange={(e) => emit(e.target.value, minute, period)}
        className={selectClass}
      >
        <option value="">--</option>
        {HOURS_12.map((h) => (
          <option key={h} value={h}>{h}</option>
        ))}
      </select>
      <span className="text-slate-400 font-mono text-[13px]">:</span>
      <select
        aria-label={`${ariaLabel} minute`}
        disabled={disabled}
        value={minute}
        onChange={(e) => emit(hour, e.target.value, period)}
        className={selectClass}
      >
        <option value="">--</option>
        {MINUTES_60.map((m) => (
          <option key={m} value={m}>{m}</option>
        ))}
      </select>
      <select
        aria-label={`${ariaLabel} AM or PM`}
        disabled={disabled}
        value={period}
        onChange={(e) => emit(hour || defaultHour, minute || defaultMinute, e.target.value as 'AM' | 'PM')}
        className={`${selectClass} font-sans font-semibold`}
      >
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
      {allowClear && value && !disabled && (
        <button
          type="button"
          onClick={() => onChange('')}
          title={`Clear ${ariaLabel}`}
          aria-label={`Clear ${ariaLabel}`}
          className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}
