import { useEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, Save } from 'lucide-react';

interface FormStackEntry {
  token: string;
  onClose: () => void;
}

const formStack: FormStackEntry[] = [];
let popListenerAttached = false;

function handleGlobalPopState() {
  if (formStack.length === 0) return;
  const currentToken = (window.history.state as { __erpFormToken?: string } | null)?.__erpFormToken;

  // Pop all entries above the current history token (handles browser Back cleanly)
  while (formStack.length > 0) {
    const top = formStack[formStack.length - 1];
    if (top.token === currentToken) break;
    formStack.pop();
    top.onClose();
  }
}

function ensurePopListener() {
  if (popListenerAttached || typeof window === 'undefined') return;
  window.addEventListener('popstate', handleGlobalPopState);
  popListenerAttached = true;
}

function generateFormToken(): string {
  return `fpf_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function scrollWorkspaceToTop() {
  try {
    window.scrollTo({ top: 0, behavior: 'auto' });
    const mainEl = document.querySelector('main');
    if (mainEl) mainEl.scrollTop = 0;
  } catch {
    // ignore scroll errors
  }
}

export interface FullPageFormProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  backLabel?: string;
  cancelLabel?: string;
  submitLabel?: string;
  savingLabel?: string;
  saving?: boolean;
  submitDisabled?: boolean;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  maxWidthClass?: string;
  headerBadge?: ReactNode;
  headerActions?: ReactNode;
  hideFooter?: boolean;
  children: ReactNode;
}

export function FullPageForm({
  open,
  onClose,
  title,
  description,
  backLabel = 'Back',
  cancelLabel = 'Cancel',
  submitLabel = 'Save',
  savingLabel = 'Saving...',
  saving = false,
  submitDisabled = false,
  onSubmit,
  maxWidthClass = 'max-w-[1280px]',
  headerBadge,
  headerActions,
  hideFooter = false,
  children,
}: FullPageFormProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const tokenRef = useRef<string | null>(null);
  const closedViaPopRef = useRef(false);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;

    ensurePopListener();
    closedViaPopRef.current = false;
    const token = generateFormToken();
    tokenRef.current = token;

    const prevState =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    window.history.pushState({ ...prevState, __erpFormToken: token }, '');

    const entry: FormStackEntry = {
      token,
      onClose: () => {
        closedViaPopRef.current = true;
        onCloseRef.current();
      },
    };
    formStack.push(entry);

    scrollWorkspaceToTop();

    return () => {
      const idx = formStack.findIndex((e) => e.token === token);
      if (idx !== -1) {
        formStack.splice(idx, 1);
      }

      // If closed programmatically (e.g., after Save or sidebar navigation),
      // strip the stale token without triggering an unwanted history.back().
      if (!closedViaPopRef.current) {
        const activeState = window.history.state as Record<string, unknown> | null;
        if (activeState && activeState.__erpFormToken === token) {
          const parentEntry = formStack[formStack.length - 1];
          if (parentEntry) {
            window.history.replaceState({ ...activeState, __erpFormToken: parentEntry.token }, '');
          } else {
            const cleaned = { ...activeState };
            delete cleaned.__erpFormToken;
            window.history.replaceState(cleaned, '');
          }
        }
      }
      tokenRef.current = null;
    };
  }, [open]);

  if (!open) return null;

  function handleBackOrCancel() {
    const token = tokenRef.current;
    const currentToken = (window.history.state as { __erpFormToken?: string } | null)?.__erpFormToken;
    if (token && currentToken === token) {
      window.history.back();
      return;
    }
    onClose();
  }

  const headerContent = (
    <div className="bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl px-4 sm:px-6 py-4 shadow-[0_1px_3px_rgba(23,37,84,0.04)]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[19px] sm:text-[21px] font-bold text-[#1E293B] dark:text-slate-100 tracking-tight leading-snug">
            {title}
          </h2>
          {headerBadge}
        </div>
        {description && (
          <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
            {description}
          </p>
        )}
      </div>
      {headerActions && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {headerActions}
        </div>
      )}
    </div>
  );

  const showSubmitActions = Boolean(onSubmit && !hideFooter);

  const footerContent = (
    <div
      className="sticky bottom-0 z-20 bg-white/95 dark:bg-[#111C33]/95 backdrop-blur-sm border border-slate-200 dark:border-[#223559] rounded-xl px-4 sm:px-6 py-3.5 shadow-[0_-4px_16px_rgba(23,37,84,0.06)]"
      data-testid="form-bottom-action-bar"
    >
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5">
        <button
          type="button"
          onClick={handleBackOrCancel}
          disabled={saving}
          className="inline-flex items-center justify-center sm:justify-start gap-1.5 px-3.5 py-2 min-h-[38px] text-[13px] font-medium bg-slate-50 dark:bg-[#162440] hover:bg-slate-100 dark:hover:bg-[#1B2D4E] border border-slate-200 dark:border-[#2E4673] text-slate-700 dark:text-slate-200 disabled:opacity-50 rounded-lg transition-colors cursor-pointer shrink-0 w-full sm:w-auto"
          aria-label={backLabel}
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          <span>{backLabel}</span>
        </button>

        {showSubmitActions && (
          <div className="flex items-center justify-end gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleBackOrCancel}
              disabled={saving}
              className="flex-1 sm:flex-none px-4 py-2 min-h-[38px] text-[13px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#162440] border border-slate-200 dark:border-[#2E4673] hover:bg-slate-50 dark:hover:bg-[#1B2D4E] disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={saving || submitDisabled}
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-5 py-2 min-h-[38px] text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white rounded-lg shadow-xs transition-colors cursor-pointer whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5 shrink-0" />
              <span>{saving ? savingLabel : submitLabel}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );

  const innerBody = (
    <div className={`space-y-4 ${maxWidthClass} mx-auto w-full`}>
      {headerContent}
      <div className="bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl p-4 sm:p-6 shadow-[0_1px_3px_rgba(23,37,84,0.04)]">
        {children}
      </div>
      {footerContent}
    </div>
  );

  if (onSubmit) {
    return (
      <form onSubmit={onSubmit} className="w-full pb-4">
        {innerBody}
      </form>
    );
  }

  return <div className="w-full pb-4">{innerBody}</div>;
}
