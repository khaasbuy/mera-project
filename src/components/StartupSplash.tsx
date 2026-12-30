import { AlertTriangle, RefreshCw } from 'lucide-react';
import usMonogramIconUrl from '../assets/us_monogram_icon.png';

export interface StartupSplashProps {
  percent: number;
  message: string;
  detail?: string;
  version?: string;
  error?: string | null;
  onRetry?: () => void;
}

declare global {
  interface Window {
    usPrintingsDesktop?: {
      isDesktop: boolean;
      getInfo: () => Promise<{
        isDesktop: boolean;
        version: string;
        dataDir: string;
        backupDir: string;
        port: number | null;
      }>;
      openDataFolder: () => Promise<void>;
      openBackupsFolder: () => Promise<void>;
      createDesktopShortcut?: () => Promise<{ ok: boolean }>;
      notifyAppReady?: () => void;
    };
  }
}

export function StartupSplash({
  percent,
  message,
  detail = 'Secure Local SQLite Engine',
  version = '3.0.0',
  error = null,
  onRetry,
}: StartupSplashProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const isReady = !error && clamped >= 100;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-[#040A18] text-white overflow-hidden select-none"
      role={error ? 'alert' : 'status'}
      aria-live="polite"
    >
      {/* Full-viewport deep navy, electric-blue & cyan gradient backdrop */}
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage:
            'radial-gradient(ellipse 80% 60% at 50% -10%, rgba(37, 99, 235, 0.32), transparent 65%), radial-gradient(ellipse 60% 52% at 92% 94%, rgba(6, 182, 212, 0.22), transparent 60%), radial-gradient(ellipse 56% 48% at 8% 84%, rgba(29, 78, 216, 0.22), transparent 62%), linear-gradient(160deg, #0B1836 0%, #061024 54%, #030816 100%)',
        }}
      />

      {/* Ambient drifting gradient orbs */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="us-splash-orb-a absolute -top-24 -left-20 w-[420px] h-[420px] rounded-full will-change-transform"
          style={{
            background:
              'radial-gradient(circle, rgba(37, 99, 235, 0.32) 0%, rgba(29, 78, 216, 0.08) 52%, transparent 72%)',
          }}
        />
        <div
          className="us-splash-orb-b absolute -bottom-28 -right-20 w-[400px] h-[400px] rounded-full will-change-transform"
          style={{
            background:
              'radial-gradient(circle, rgba(6, 182, 212, 0.26) 0%, rgba(56, 189, 248, 0.07) 52%, transparent 72%)',
          }}
        />
      </div>

      {/* Flowing full-viewport translucent gradient waves */}
      <div
        className="us-splash-waves pointer-events-none fixed inset-x-0 bottom-0 h-[46%] overflow-hidden"
        aria-hidden="true"
      >
        <div className="us-splash-wave-a absolute bottom-0 left-0 w-[200%] h-full will-change-transform">
          <svg viewBox="0 0 1200 220" preserveAspectRatio="none" className="w-full h-full block">
            <defs>
              <linearGradient id="reactWaveGradA" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="rgba(29, 78, 216, 0.20)" />
                <stop offset="25%" stopColor="rgba(6, 182, 212, 0.16)" />
                <stop offset="50%" stopColor="rgba(29, 78, 216, 0.20)" />
                <stop offset="75%" stopColor="rgba(56, 189, 248, 0.15)" />
                <stop offset="100%" stopColor="rgba(29, 78, 216, 0.20)" />
              </linearGradient>
            </defs>
            <path
              fill="url(#reactWaveGradA)"
              d="M0,130 C150,75 300,175 450,120 C525,92 565,112 600,130 C750,75 900,175 1050,120 C1125,92 1165,112 1200,130 L1200,220 L0,220 Z"
            />
          </svg>
        </div>
        <div className="us-splash-wave-b absolute bottom-0 left-0 w-[200%] h-full opacity-75 will-change-transform">
          <svg viewBox="0 0 1200 220" preserveAspectRatio="none" className="w-full h-full block">
            <defs>
              <linearGradient id="reactWaveGradB" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="rgba(56, 189, 248, 0.11)" />
                <stop offset="30%" stopColor="rgba(37, 99, 235, 0.17)" />
                <stop offset="50%" stopColor="rgba(56, 189, 248, 0.11)" />
                <stop offset="80%" stopColor="rgba(6, 182, 212, 0.16)" />
                <stop offset="100%" stopColor="rgba(56, 189, 248, 0.11)" />
              </linearGradient>
            </defs>
            <path
              fill="url(#reactWaveGradB)"
              d="M0,158 C180,108 320,192 480,148 C540,132 572,146 600,158 C780,108 920,192 1080,148 C1140,132 1172,146 1200,158 L1200,220 L0,220 Z"
            />
          </svg>
        </div>
      </div>

      {/* Subtle geometric registration grid */}
      <div
        className="pointer-events-none fixed inset-0"
        aria-hidden="true"
        style={{
          backgroundImage:
            'linear-gradient(rgba(148,163,184,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(148,163,184,0.04) 1px, transparent 1px)',
          backgroundSize: '36px 36px',
          maskImage: 'radial-gradient(ellipse 58% 54% at 50% 42%, black 12%, transparent 74%)',
        }}
      />

      {/* Frosted glass centerpiece card */}
      <div className="us-splash-card relative w-full max-w-[560px] rounded-[18px] border border-[#60A5FA]/25 bg-[#081530]/60 backdrop-blur-xl shadow-[0_28px_80px_rgba(2,6,20,0.78),inset_0_1px_0_rgba(255,255,255,0.14)] overflow-hidden">
        <div
          className="mx-7 h-[1.5px]"
          style={{
            background:
              'linear-gradient(90deg, transparent 0%, rgba(59,130,246,0.55) 28%, rgba(56,189,248,0.95) 50%, rgba(59,130,246,0.55) 72%, transparent 100%)',
          }}
        />

        <div className="px-8 sm:px-11 pt-10 pb-7 flex flex-col items-center text-center">
          {/* Original US Monogram Logo with soft electric-blue/cyan aura & glass ring */}
          <div className="relative w-[118px] h-[118px] flex items-center justify-center mb-6">
            <div
              className="us-splash-aura pointer-events-none absolute -inset-6 rounded-full will-change-transform"
              style={{
                background:
                  'radial-gradient(circle, rgba(56, 189, 248, 0.42) 0%, rgba(37, 99, 235, 0.28) 38%, rgba(6, 182, 212, 0.08) 62%, transparent 75%)',
              }}
            />
            <div
              className="us-splash-ring pointer-events-none absolute -inset-[7px] rounded-[26px] border border-[#38BDF8]/25 shadow-[0_0_28px_rgba(37,99,235,0.22),inset_0_1px_0_rgba(255,255,255,0.16)]"
              style={{
                background:
                  'linear-gradient(145deg, rgba(255,255,255,0.08), rgba(14,30,68,0.22))',
              }}
            />
            <div className="us-splash-logo relative w-[96px] h-[96px] rounded-[22px] flex items-center justify-center bg-white/[0.05] shadow-[0_16px_38px_rgba(2,6,20,0.62),0_0_24px_rgba(56,189,248,0.22)] will-change-transform">
              <img
                src={usMonogramIconUrl}
                alt="US Printings Monogram Logo"
                className="w-[92px] h-[92px] object-contain rounded-[18px] block"
                draggable={false}
              />
            </div>
          </div>

          <h1
            className="us-splash-title text-[21px] sm:text-[24px] font-bold tracking-[0.11em] leading-tight text-transparent bg-clip-text"
            style={{
              backgroundImage: 'linear-gradient(180deg, #FFFFFF 0%, #E0F2FE 78%, #93C5FD 100%)',
            }}
          >
            US PRINTING PRESS ERP
          </h1>
          <p className="us-splash-subtitle mt-2 text-[13px] font-normal tracking-[0.045em] text-slate-300">
            Professional Printing Management System
          </p>
          <div
            className="us-splash-line mt-4 h-[1.5px] w-16 rounded-full"
            style={{
              background: 'linear-gradient(90deg, transparent, #38BDF8, #2563EB, transparent)',
            }}
          />

          {/* Thin premium blue-to-cyan gradient progress dock */}
          <div className="us-splash-dock mt-8 w-full text-left">
            <div className="flex items-center justify-between gap-3 mb-2 text-[12px]">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-[7px] h-[7px] rounded-full shrink-0 ${
                    error
                      ? 'bg-red-500 shadow-[0_0_10px_rgba(239,68,68,0.85)]'
                      : isReady
                        ? 'bg-emerald-500 shadow-[0_0_10px_rgba(34,197,94,0.85)]'
                        : 'bg-[#38BDF8] shadow-[0_0_10px_rgba(56,189,248,0.9)] animate-pulse'
                  }`}
                />
                <span className="text-blue-100 font-medium tracking-[0.015em] truncate">
                  {message}
                </span>
              </div>
              <span className="text-[11.5px] font-semibold tabular-nums tracking-[0.04em] text-sky-300 shrink-0">
                {clamped}%
              </span>
            </div>

            <div
              className="relative h-1 w-full rounded-full bg-slate-400/15 overflow-hidden shadow-inner"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={clamped}
            >
              <div
                className="relative h-full rounded-full overflow-hidden transition-[width] duration-300 ease-out"
                style={{
                  width: `${clamped}%`,
                  background: error
                    ? 'linear-gradient(90deg, #B91C1C, #EF4444)'
                    : isReady
                      ? 'linear-gradient(90deg, #1D4ED8 0%, #06B6D4 60%, #22C55E 100%)'
                      : 'linear-gradient(90deg, #1D4ED8 0%, #2563EB 42%, #06B6D4 78%, #67E8F9 100%)',
                  boxShadow: error
                    ? '0 0 12px rgba(239,68,68,0.5)'
                    : isReady
                      ? '0 0 14px rgba(34,197,94,0.55)'
                      : '0 0 14px rgba(56,189,248,0.65)',
                }}
              >
                {!error && !isReady && (
                  <div
                    className="us-splash-sheen absolute inset-0 will-change-transform"
                    style={{
                      background:
                        'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.55) 50%, transparent 100%)',
                    }}
                  />
                )}
              </div>
            </div>

            {error && (
              <div className="mt-4 rounded-xl border border-red-400/40 bg-red-950/50 backdrop-blur-sm px-4 py-3 text-left">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-semibold text-white">
                      Database Connection Error
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-red-200 break-words">
                      {error}
                    </p>
                  </div>
                </div>
                {onRetry && (
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={onRetry}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-[#1D4ED8] to-[#0284C7] hover:from-[#2563EB] hover:to-[#0EA5E9] text-white text-[12px] font-semibold transition-all cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Retry Connection
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="mt-4 flex items-center justify-between text-[11px] text-[#8EA3C2] tracking-[0.03em]">
              <span>Version {version}</span>
              <span>{detail}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
