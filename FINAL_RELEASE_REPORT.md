# US PRINTING PRESS ERP — Final Production Audit & Release Report

**Version**: `3.0.0`
**Date**: 2026-12-30
**Architecture**: React 19 + TypeScript + Vite 8 + Express 4 + SQLite (`node:sqlite`, WAL mode) + Electron 35 / electron-builder 26

---

## 1. Total Errors Discovered

**3 genuine issues discovered during this final audit** (plus 1 environment-scoped package advisory assessed as non-reachable in this app):

1. **Missing React UI Error Boundary (`src/main.tsx`)** — An unexpected rendering error in any screen could crash the entire app window to a blank screen.
2. **Database Restore Post-Swap Recovery Gap (`server/db.ts`)** — If a restored SQLite file passed pre-swap checks but unexpectedly failed the post-swap integrity check, the error was thrown without automatically reverting to the safety backup taken moments earlier.
3. **Spreadsheet Dependency Advisory (`xlsx@0.18.5`)** — Flagged by `bun audit` for issues when *parsing* untrusted spreadsheet files. Verified non-reachable here because the codebase calls `xlsx` strictly for *exporting* trusted app data (`XLSX.read` / `readFile` is never called anywhere).

*(Note: During initial automated checks, two earlier bulk-feature mismatches were already resolved and verified prior to this pass: attendance metric field casing in `server/bulkRoutes.ts` and batch invoice PDF ZIP input shape in `src/components/InvoicesPaymentsView.tsx`.)*

---

## 2. Errors Fixed

| # | Area | File | Fix Applied |
|---|---|---|---|
| 1 | UI Crash Resilience | `src/components/ui/ErrorBoundary.tsx`, `src/main.tsx` | Added a navy-and-blue `ErrorBoundary` wrapping `<App />` with **Try Again** and **Reload App** recovery while protecting SQLite data. |
| 2 | Restore Safety | `server/db.ts` | Updated `restoreDatabaseFromBackup()` to automatically roll back to the freshly created safety backup if a restored file fails the post-swap `PRAGMA integrity_check`. |

---

## 3. Tests Passed (Actually Executed)

| Test Suite / Check | Result | Details |
|---|---|---|
| Unit & Bulk Integration Suites (`npx tsx --test ...`) | **55 / 55 PASS** | `attendanceMath`, `erpMath`, `invoiceFields`, `invoiceFilename`, `paymentReport`, `purchaseMath`, `reportFilters`, `zip`, and `server/bulkRoutes.test.ts` (isolated temp DBs) |
| Part 3 Full E2E Suite (`tests/part3-e2e.test.ts`) | **10 / 10 PASS** | Atomic numbering (20 concurrent), full printing workflow & ledger reconciliation, zero-financial Machine Slips, RBAC masking, custom roles, analytics presets, backup/verify/corrupt-guard/restore, expenses/suppliers/purchases/payroll, concurrency, audit logs & health |
| Real Database Copy Module Sweep (isolated temp snapshot) | **23 / 23 HTTP 200 PASS** | `health`, `auth/status`, `auth/me`, `dashboard`, `customers`, `customers/:id/profile`, `job-orders`, `invoices`, `payments`, `expenses`, `suppliers`, `purchases`, `employees`, `attendance`, `salaries`, `master-data/products`, `master-data/machines`, `settings`, `backups`, `users`, `roles`, `audit-logs`, `reports/analytics`, `system/info` |
| Financial Integrity Audit (real DB copy) | **PASS (0 issues)** | Checked all 26 invoices (`subtotal - discount + tax = total`: 0 mismatches, 0 overpaid), all 26 payments (0 non-positive), foreign keys (`PRAGMA foreign_key_check`: 0 issues) |
| Backup & Restore Cycle (isolated copy) | **PASS** | Created snapshot (`usprintings-backup-*.sqlite`), verified `ok` across 41 tables, restored cleanly with automatic safety backup created |
| Security Spot Checks | **PASS** | Unauthenticated `401` on 6 sensitive endpoints; path traversal blocked (`400`) on backup download; zero `dangerouslySetInnerHTML`/`innerHTML`/`eval` |
| TypeScript Lint (`tsc --noEmit`) | **PASS (0 errors)** | Clean compilation across frontend and backend |
| Production Build (`vite build` + `esbuild server.ts`) | **PASS** | `dist/` (including `favicon.png`, `app-icon.png`, bundled `us_monogram_icon-*.png`) and `server.js` (`514.3 KB`) |
| Desktop Script Syntax & Pure-ASCII Checks | **PASS** | `node --check` on `desktop/main.cjs`, `desktop/preload.cjs`, `desktop/scripts/snapshot-db.mjs`; all PowerShell/batch/config files verified pure 7-bit ASCII |
| Live Dev Server Health Check | **PASS** | `GET /api/health` returned `ok: true`, `db_connected: true`, `app_version: "3.0.0"` |

---

## 4. Tests Failed or Not Executed

- **Automated tests failed**: **0**
- **Not executed (environment constraint)**:
  - **Windows EXE compilation & clean Windows 10/11 PC runtime test**: This workspace runs on **Linux x86_64** without Windows, Wine, or `desktop/node_modules`. Therefore `desktop\build-portable-win.bat` / `electron-builder` cannot produce or launch `US_PRINTINGS_ERP.exe` inside this container, and visual verification on a live Windows taskbar / desktop shortcut must be completed on a Windows 10/11 (64-bit) PC.
  - **Interactive browser click-through across every modal/resolution**: Verified via API/E2E/unit suites and TypeScript checks; final visual walkthrough in Electron on Windows is recommended.
- **Not present in codebase**:
  - **Quotations module & quotation-to-order conversion**: This repository has no Quotations table, route, or UI view (orders start directly as Job Orders). No fake/placeholder Quotations module was added.

---

## 5. Database Safety Results

- Live `database.db` read-only audit: `PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check = []`, **41 tables**, real business records intact (`users: 1`, `roles: 7`, `customers: 16`, `job_orders: 25`, `invoices: 26`, `payments: 26`, `expenses: 15`, `suppliers: 8`, `purchases: 10`, `employees: 10`, `salary_payments: 14`, `attendance_records: 1`, `products: 11`, `audit_logs: 24`, `document_sequences: 11`).
- Live `database.db` was **never modified or overwritten** during testing (all destructive/write tests ran against isolated temporary copies in `/tmp/`).
- Desktop packaging stores live data in `%APPDATA%\US_PRINTINGS_ERP\data\database.db` (survives updates and uninstalls) with clean single-instance locking and graceful `WAL` checkpoint shutdown over `stdin`.

---

## 6. Security Audit Results

- **Password hashing**: Per-user 16-byte random salt + `scrypt` (64-byte derived key) + constant-time comparison (`timingSafeEqual`).
- **Sessions & tokens**: 32-byte random Bearer tokens stored as SHA-256 hashes in SQLite, kept strictly in JS memory on the client (never stored in `localStorage`).
- **Access control**: Global `requireAuth` middleware guards all protected routes; every mutating endpoint enforces explicit role permissions (`requirePermission` / `requireAnyPermission`). Employees endpoint masks salary fields without permission.
- **Brute-force protection**: Login throttled to 15 failed attempts per 15 minutes per IP + username (`429`).
- **SQL & command safety**: Parameterized queries across routes; strict allow-lists for `MASTER_KEYS`, bulk update columns, and sort fields; no `shell: true`, `eval`, or raw HTML injection.
- **Backup file safety**: Strict `path.basename` + filename regex + `targetPath.startsWith(BACKUP_DIR + path.sep)` confinement + SQLite integrity verification before swap + auto-rollback on post-swap error.
- **Dependency audit (`bun audit`)**: Flagged `xlsx@0.18.5` for spreadsheet *parsing* advisories; confirmed export-only in this project (no `XLSX.read` / `readFile`). Keep in mind if spreadsheet import is ever added later.

---

## 7. EXE Build Status

- **Status**: **Packaging Ready — Pending Windows Execution** (actual `.exe` cannot be compiled on Linux).
- **Packaging stack**: Electron `^35.2.1` + `electron-builder` `^26.0.12` in `desktop/`.
- **Configured metadata**:
  - Product Name: `US PRINTING PRESS ERP`
  - File Description: `Printing Press Management Software`
  - Version: `3.0.0`
  - Executable: `US_PRINTINGS_ERP.exe` (`x64`)
  - Icon editing enabled (`signAndEditExecutable: true`, `CSC_IDENTITY_AUTO_DISCOVERY=false` in build script for unsigned builds).
  - Optional NSIS installer script ready (`npm run dist:win-nsis` in `desktop/`) with `createDesktopShortcut: always`, `createStartMenuShortcut: true`, and `deleteAppDataOnUninstall: false`.

---

## 8. Startup & Logo Verification

- Multi-resolution Windows ICO verified at binary level (`desktop/assets/icon.ico`, **120,345 bytes**):
  - **6 exact 32-bit layers**: `16×16`, `32×32`, `48×48`, `64×64`, `128×128`, `256×256` (PNG).
- Original US monogram PNG (`desktop/assets/icon.png` + bundled `src/assets/us_monogram_icon.png`) and white logo (`desktop/assets/logo-white.png`) verified present and bundled into both `dist/` and `electron-builder` `files` / `extraResources`.
- Animated navy, electric-blue, and cyan splash screen verified in both `desktop/splash.html` (Electron) and `src/components/StartupSplash.tsx` (React), with real progress stages, flowing gradient waves, logo zoom/glow reveal, reduced-motion support, and retry/log error recovery.

---

## 9. Remaining Known Limitations

1. **Windows EXE compilation** must be run on a Windows 10/11 (64-bit) PC with Node.js 22+ installed at build time (no Node.js needed on end-user PCs).
2. **Unsigned binary**: Without an OV/EV code-signing certificate, Windows SmartScreen will show a standard warning on first run (*More info → Run anyway*).
3. **Quotations module** does not exist in this codebase.
4. **In-memory session tokens**: Refreshing or closing the app requires signing in again (intentional security tradeoff).
5. **`xlsx@0.18.5`**: Safe for export-only use; replace or upgrade before ever adding untrusted Excel/CSV *file import*.

---

## 10. Exact Location of the Final EXE

- **Not yet generated in this Linux container.**
- **To build on Windows 10/11 (64-bit)**: double-click `desktop\build-portable-win.bat` (or run `powershell -NoProfile -ExecutionPolicy Bypass -File .\desktop\build-portable-win.ps1`).
- **Expected output locations after running on Windows**:
  - Portable EXE folder: `US_PRINTINGS_ERP_PORTABLE\US_PRINTINGS_ERP.exe`
  - Portable ZIP archive: `US_PRINTINGS_ERP_PORTABLE.zip`
  - Optional Desktop shortcut helper inside portable folder: `US_PRINTINGS_ERP_PORTABLE\Create Desktop Shortcut.bat`
