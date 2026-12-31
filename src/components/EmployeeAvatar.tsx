import { useState } from 'react';
import { getEmployeeInitials } from '../lib/employeeImage';

interface EmployeeAvatarProps {
  name?: string | null;
  photoDataUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<EmployeeAvatarProps['size']>, string> = {
  xs: 'h-7 w-7 text-[10px]',
  sm: 'h-9 w-9 text-xs',
  md: 'h-11 w-11 text-sm',
  lg: 'h-14 w-14 text-base',
  xl: 'h-24 w-24 text-2xl',
};

const PALETTES = [
  'bg-[#1B365D] text-white',
  'bg-sky-700 text-white',
  'bg-indigo-700 text-white',
  'bg-teal-700 text-white',
  'bg-slate-700 text-white',
  'bg-blue-700 text-white',
];

function pickPalette(name?: string | null): string {
  const s = String(name || '');
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return PALETTES[hash % PALETTES.length];
}

export function EmployeeAvatar({ name, photoDataUrl, size = 'md', className = '' }: EmployeeAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const validPhoto = Boolean(photoDataUrl && !imgFailed && photoDataUrl.startsWith('data:image/'));
  const sizeClass = SIZE_CLASSES[size];

  if (validPhoto) {
    return (
      <img
        src={photoDataUrl!}
        alt={name ? `${name} profile photo` : 'Employee photo'}
        onError={() => setImgFailed(true)}
        className={`${sizeClass} shrink-0 rounded-full object-cover ring-2 ring-slate-200 dark:ring-slate-700 bg-slate-100 dark:bg-slate-800 ${className}`}
      />
    );
  }

  return (
    <div
      aria-label={name ? `${name} avatar` : 'Employee avatar'}
      className={`${sizeClass} ${pickPalette(name)} shrink-0 rounded-full flex items-center justify-center font-bold tracking-wide ring-2 ring-slate-200 dark:ring-slate-700 select-none ${className}`}
    >
      {getEmployeeInitials(name)}
    </div>
  );
}
