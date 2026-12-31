export type UiThemeMode = 'executive' | 'light' | 'compact';

export const UI_THEME_STORAGE_KEY = 'usprintings_ui_mode';

export interface UiThemeOption {
  id: UiThemeMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const UI_THEME_OPTIONS: UiThemeOption[] = [
  {
    id: 'executive',
    label: 'Executive Navy',
    shortLabel: 'Executive',
    description: 'Deep navy sidebar, pure white header, navy table headers, balanced spacing.',
  },
  {
    id: 'light',
    label: 'Light Studio',
    shortLabel: 'Light',
    description: 'Crisp white sidebar with hairline border, airy daylight canvas, navy summary bar.',
  },
  {
    id: 'compact',
    label: 'Compact Command',
    shortLabel: 'Compact',
    description: 'Slim icon-first deep navy rail, tight rows, and maximum records per screen.',
  },
];

export function readStoredUiThemeMode(): UiThemeMode {
  try {
    const val = localStorage.getItem(UI_THEME_STORAGE_KEY);
    if (val === 'executive' || val === 'light' || val === 'compact') {
      return val;
    }
  } catch {
    // ignore storage errors
  }
  return 'executive';
}

export function applyUiThemeMode(mode: UiThemeMode): void {
  document.documentElement.setAttribute('data-ui-mode', mode);
  try {
    localStorage.setItem(UI_THEME_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}
