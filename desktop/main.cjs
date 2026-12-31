'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, shell } = require('electron');

const APP_TITLE = 'US PRINTING PRESS ERP';
const APP_USER_MODEL_ID = 'com.usprintings.erp';
const APP_DATA_DIR_NAME = 'US_PRINTINGS_ERP';
const HEALTH_TIMEOUT_MS = 25000;
const HEALTH_POLL_INTERVAL_MS = 180;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const SPLASH_FADE_MS = 260;
const APP_READY_FALLBACK_MS = 3500;

// Ensure Windows Taskbar groups this app cleanly and displays our custom icon
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

// Guarantee persistent user data always resolves to %APPDATA%\US_PRINTINGS_ERP\data\database.db
app.setName(APP_DATA_DIR_NAME);
try {
  app.setPath('userData', path.join(app.getPath('appData'), APP_DATA_DIR_NAME));
} catch {
  // Fallback to Electron default if appData lookup is unavailable
}

let mainWindow = null;
let splashWindow = null;
let backendProcess = null;
let backendPort = null;
let isQuitting = false;
let isBootstrapping = false;
let hasRevealedMain = false;
let revealFallbackTimer = null;
let activeDataDir = '';
let activeDbPath = '';
let activeBackupDir = '';
let activeLogPath = '';
let lastSplashStatus = {
  state: 'loading',
  percent: 12,
  message: 'Initializing Application',
  detail: 'Secure Local SQLite Engine',
  version: app.getVersion(),
};

// Single-instance lock prevents two processes from competing over SQLite WAL files
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow && hasRevealedMain) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } else if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.focus();
  }
});

function resolveAppIconPath() {
  const winIco = path.join(__dirname, 'assets', 'icon.ico');
  const fallbackPng = path.join(__dirname, 'assets', 'icon.png');
  const resIco = process.resourcesPath ? path.join(process.resourcesPath, 'assets', 'icon.ico') : '';

  if (process.platform === 'win32') {
    if (resIco && fs.existsSync(resIco)) return resIco;
    if (fs.existsSync(winIco)) return winIco;
  }
  if (fs.existsSync(fallbackPng)) return fallbackPng;
  if (fs.existsSync(winIco)) return winIco;
  return undefined;
}

function loadAppIcon() {
  const iconPath = resolveAppIconPath();
  if (!iconPath) return undefined;
  const img = nativeImage.createFromPath(iconPath);
  return img.isEmpty() ? undefined : img;
}

function isValidSqliteFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (stat.size < 4096) return false;
    const buf = Buffer.alloc(16);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, buf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString('utf8', 0, 15) === 'SQLite format 3';
  } catch {
    return false;
  }
}

function getPortableExeDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }
  return path.dirname(app.getPath('exe'));
}

function resolveRuntimePaths() {
  const isPackaged = app.isPackaged;
  if (isPackaged) {
    const resDir = process.resourcesPath;
    const serverDir = path.join(resDir, 'app-server');
    const cjsEntry = path.join(serverDir, 'server.cjs');
    const esmEntry = path.join(serverDir, 'server.js');
    return {
      nodeExe: path.join(resDir, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'),
      serverDir,
      serverEntry: fs.existsSync(cjsEntry) ? cjsEntry : esmEntry,
      staticDir: path.join(serverDir, 'dist'),
      seedDbPath: path.join(resDir, 'seed-db', 'database.db'),
    };
  }
  const repoRoot = path.resolve(__dirname, '..');
  const devCjsEntry = path.join(repoRoot, 'server.cjs');
  const devEsmEntry = path.join(repoRoot, 'server.js');
  return {
    nodeExe: process.env.NODE_BIN || 'node',
    serverDir: repoRoot,
    serverEntry: fs.existsSync(devCjsEntry) ? devCjsEntry : devEsmEntry,
    staticDir: path.join(repoRoot, 'dist'),
    seedDbPath: path.join(repoRoot, 'database.db'),
  };
}

/**
 * Resolves a persistent writable user data directory that survives updates and uninstalls.
 * - Priority 1: Explicit US_PRINTINGS_DATA_DIR override
 * - Priority 2: Existing database.db in <exe-dir>/data/ (portable side-by-side mode)
 * - Priority 3: OS persistent userData directory (%APPDATA%\US_PRINTINGS_ERP\data on Windows)
 */
function ensurePersistentDatabase(seedDbPath) {
  let dataDir;
  if (process.env.US_PRINTINGS_DATA_DIR) {
    dataDir = path.resolve(process.env.US_PRINTINGS_DATA_DIR);
  } else {
    const portableCandidate = path.join(getPortableExeDir(), 'data');
    if (isValidSqliteFile(path.join(portableCandidate, 'database.db'))) {
      dataDir = portableCandidate;
    } else {
      dataDir = path.join(app.getPath('userData'), 'data');
    }
  }

  const backupDir = path.join(dataDir, 'backups');
  const logDir = path.join(dataDir, 'logs');
  const dbPath = path.join(dataDir, 'database.db');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });

  // Verify directory is genuinely writable
  const probe = path.join(dataDir, '.write-check');
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);

  // Never overwrite an existing database.db!
  if (!fs.existsSync(dbPath)) {
    if (isValidSqliteFile(seedDbPath)) {
      const tmpCopy = `${dbPath}.initializing`;
      fs.copyFileSync(seedDbPath, tmpCopy);
      fs.renameSync(tmpCopy, dbPath);
    }
  } else if (!isValidSqliteFile(dbPath)) {
    throw new Error(
      `Existing database file appears invalid or corrupted:\n${dbPath}\n\n` +
      `To protect your business records, ${APP_TITLE} stopped before overwriting it.\n` +
      `Restore from a backup inside:\n${backupDir}`
    );
  }

  return {
    dataDir,
    dbPath,
    backupDir,
    logPath: path.join(logDir, 'server.log'),
  };
}

function appendLog(logPath, line) {
  if (!logPath) return;
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_LOG_BYTES) {
      const prev = `${logPath}.prev`;
      if (fs.existsSync(prev)) fs.unlinkSync(prev);
      fs.renameSync(logPath, prev);
    }
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // ignore logging failure
  }
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr !== 'object') {
        srv.close(() => reject(new Error('Could not allocate a local port.')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function checkHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/health',
        timeout: 1500,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve({ ok: false, dbConnected: false });
            return;
          }
          try {
            const parsed = JSON.parse(body);
            resolve({
              ok: Boolean(parsed && parsed.ok === true),
              dbConnected: Boolean(parsed && parsed.db_connected === true),
            });
          } catch {
            resolve({ ok: false, dbConnected: false });
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, dbConnected: false }); });
    req.on('error', () => resolve({ ok: false, dbConnected: false }));
  });
}

async function waitForBackend(port, child, getStderr) {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const detail = getStderr().trim();
      throw new Error(
        `The local ERP backend stopped unexpectedly (exit code ${child.exitCode}).` +
        (detail ? `\n\nDetails:\n${detail.slice(0, 1400)}` : '')
      );
    }
    const health = await checkHealth(port);
    if (health.ok && health.dbConnected) return;
    await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
  }
  throw new Error(
    `The local ERP backend did not respond within ${Math.round(HEALTH_TIMEOUT_MS / 1000)} seconds on 127.0.0.1:${port}.`
  );
}

function sendSplashStatus(patch) {
  lastSplashStatus = {
    ...lastSplashStatus,
    version: app.getVersion(),
    ...patch,
  };
  if (splashWindow && !splashWindow.isDestroyed() && !splashWindow.webContents.isDestroyed()) {
    splashWindow.webContents.send('splash:status', lastSplashStatus);
  }
}

function createSplashWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.focus();
    return;
  }

  const appIcon = loadAppIcon();
  splashWindow = new BrowserWindow({
    width: 560,
    height: 390,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    center: true,
    show: false,
    title: APP_TITLE,
    icon: appIcon,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  splashWindow.once('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.show();
      sendSplashStatus(lastSplashStatus);
    }
  });

  splashWindow.webContents.on('did-finish-load', () => {
    sendSplashStatus(lastSplashStatus);
  });

  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
  splashWindow.on('closed', () => { splashWindow = null; });
}

function createDesktopShortcutOnWindows() {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      reject(new Error('Desktop shortcuts can only be created on Windows.'));
      return;
    }

    const scriptCandidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'scripts', 'create-desktop-shortcut.ps1') : '',
      path.join(__dirname, 'scripts', 'create-desktop-shortcut.ps1'),
    ].filter(Boolean);
    const scriptPath = scriptCandidates.find((p) => fs.existsSync(p));
    if (!scriptPath) {
      reject(new Error('Desktop shortcut helper script was not found.'));
      return;
    }

    const exePath = app.getPath('exe');
    const iconPath = resolveAppIconPath() || exePath;
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        windowsHide: true,
        env: {
          ...process.env,
          US_ERP_EXE_PATH: exePath,
          US_ERP_ICON_PATH: iconPath,
        },
      }
    );

    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `Shortcut script exited with code ${code}.`));
    });
  });
}

function buildAppMenu() {
  const fileSubmenu = [
    {
      label: 'Open Data Folder',
      click: () => { if (activeDataDir) shell.openPath(activeDataDir); },
    },
    {
      label: 'Open Backups Folder',
      click: () => { if (activeBackupDir) shell.openPath(activeBackupDir); },
    },
    {
      label: 'Open Server Log',
      click: () => { if (activeLogPath) shell.openPath(activeLogPath); },
    },
  ];

  if (process.platform === 'win32') {
    fileSubmenu.push({
      label: 'Create Desktop Shortcut',
      click: async () => {
        try {
          await createDesktopShortcutOnWindows();
          dialog.showMessageBox(mainWindow || undefined, {
            type: 'info',
            title: APP_TITLE,
            message: 'Desktop Shortcut Created',
            detail: 'US PRINTING PRESS ERP shortcut with the official US icon has been added to your Desktop.',
          });
        } catch (err) {
          dialog.showMessageBox(mainWindow || undefined, {
            type: 'error',
            title: APP_TITLE,
            message: 'Could Not Create Desktop Shortcut',
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      },
    });
  }

  fileSubmenu.push({ type: 'separator' });
  fileSubmenu.push({ role: 'quit', label: `Exit ${APP_TITLE}` });

  const template = [
    {
      label: 'File',
      submenu: fileSubmenu,
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check Server Status',
          click: async () => {
            const status = backendPort ? await checkHealth(backendPort) : { ok: false, dbConnected: false };
            const healthy = status.ok && status.dbConnected;
            dialog.showMessageBox(mainWindow || undefined, {
              type: healthy ? 'info' : 'warning',
              title: APP_TITLE,
              message: healthy ? 'Local ERP Server is Healthy' : 'Local ERP Server Not Responding',
              detail: `Address: http://127.0.0.1:${backendPort || 'N/A'}\nDatabase: ${activeDbPath}\nBackups: ${activeBackupDir}\nLog: ${activeLogPath}`,
            });
          },
        },
        {
          label: `About ${APP_TITLE}`,
          click: () => {
            dialog.showMessageBox(mainWindow || undefined, {
              type: 'info',
              title: `About ${APP_TITLE}`,
              message: `${APP_TITLE} v${app.getVersion()}`,
              detail: 'Printing Press Management Software.\nBackend: Bundled Node.js 22+ sidecar + SQLite (WAL mode).',
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function revealMainWindow() {
  if (hasRevealedMain) return;
  hasRevealedMain = true;
  if (revealFallbackTimer) {
    clearTimeout(revealFallbackTimer);
    revealFallbackTimer = null;
  }

  sendSplashStatus({
    state: 'ready',
    percent: 100,
    message: 'Application Ready',
    detail: 'Opening Workspace',
  });

  const activeSplash = splashWindow;
  if (activeSplash && !activeSplash.isDestroyed() && !activeSplash.webContents.isDestroyed()) {
    activeSplash.webContents.send('splash:fade-out');
  }

  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
    }
  }, SPLASH_FADE_MS);
}

function createMainWindow(port) {
  const appIcon = loadAppIcon();
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1024,
    minHeight: 640,
    title: APP_TITLE,
    icon: appIcon,
    backgroundColor: '#061024',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.platform === 'win32' && appIcon) {
    mainWindow.setIcon(appIcon);
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('blob:') || url.startsWith('about:')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (!hasRevealedMain) {
      sendSplashStatus({
        state: 'loading',
        percent: 88,
        message: 'Preparing Dashboard',
        detail: 'Finalizing Workspace Interface',
      });
      // Safety fallback in case the renderer cannot emit erp:app-ready
      revealFallbackTimer = setTimeout(() => {
        revealMainWindow();
      }, APP_READY_FALLBACK_MS);
      revealFallbackTimer.unref();
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (!hasRevealedMain && mainWindow && !mainWindow.webContents.isLoading()) {
      sendSplashStatus({
        state: 'loading',
        percent: 90,
        message: 'Preparing Dashboard',
        detail: 'Finalizing Workspace Interface',
      });
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDesc) => {
    appendLog(activeLogPath, `Main window load failed (${errorCode}): ${errorDesc}`);
    sendSplashStatus({
      state: 'error',
      percent: 88,
      message: 'Failed to Load Interface',
      detail: 'Startup interrupted',
      errorTitle: 'Interface Loading Error',
      errorDetail: `${errorDesc || 'Unable to load local workspace'} (code ${errorCode}).`,
      hasLog: Boolean(activeLogPath && fs.existsSync(activeLogPath)),
    });
  });

  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(`http://127.0.0.1:${port}`);
}

function stopBackendGracefully() {
  return new Promise((resolve) => {
    if (!backendProcess || backendProcess.exitCode !== null) {
      backendProcess = null;
      resolve();
      return;
    }

    const child = backendProcess;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      backendProcess = null;
      resolve();
    };

    const forceTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish();
    }, 5000);
    forceTimer.unref();

    child.once('exit', () => {
      clearTimeout(forceTimer);
      finish();
    });

    appendLog(activeLogPath, 'Requesting graceful backend shutdown (WAL checkpoint)...');
    try {
      if (child.stdin && child.stdin.writable) {
        child.stdin.write('SHUTDOWN\n');
        child.stdin.end();
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
  });
}

ipcMain.handle('erp:get-desktop-info', () => ({
  isDesktop: true,
  version: app.getVersion(),
  dataDir: activeDataDir,
  backupDir: activeBackupDir,
  port: backendPort,
}));

ipcMain.handle('erp:open-data-folder', async () => {
  if (activeDataDir) await shell.openPath(activeDataDir);
});

ipcMain.handle('erp:open-backups-folder', async () => {
  if (activeBackupDir) await shell.openPath(activeBackupDir);
});

ipcMain.handle('erp:create-desktop-shortcut', async () => {
  await createDesktopShortcutOnWindows();
  return { ok: true };
});

ipcMain.on('erp:app-ready', () => {
  revealMainWindow();
});

ipcMain.on('splash:retry', async () => {
  if (isBootstrapping) return;
  await stopBackendGracefully();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
    mainWindow = null;
  }
  hasRevealedMain = false;
  startBootstrap();
});

ipcMain.on('splash:open-log', () => {
  if (activeLogPath && fs.existsSync(activeLogPath)) {
    shell.openPath(activeLogPath);
  }
});

ipcMain.on('splash:quit', () => {
  app.quit();
});

async function bootstrap() {
  isBootstrapping = true;
  hasRevealedMain = false;

  sendSplashStatus({
    state: 'loading',
    percent: 12,
    message: 'Initializing Application',
    detail: 'Verifying Desktop Runtime',
  });
  createSplashWindow();
  buildAppMenu();

  const paths = resolveRuntimePaths();
  if (app.isPackaged && !fs.existsSync(paths.nodeExe)) {
    throw new Error(`Bundled Node.js runtime not found:\n${paths.nodeExe}`);
  }
  if (!fs.existsSync(paths.serverEntry)) {
    throw new Error(`Compiled backend bundle (server.cjs / server.js) not found:\n${paths.serverEntry}`);
  }
  if (!fs.existsSync(path.join(paths.staticDir, 'index.html'))) {
    throw new Error(`Production frontend build (dist/index.html) not found:\n${paths.staticDir}`);
  }

  sendSplashStatus({
    state: 'loading',
    percent: 35,
    message: 'Connecting to Local Database',
    detail: 'Checking SQLite Storage & Integrity',
  });

  const storage = ensurePersistentDatabase(paths.seedDbPath);
  activeDataDir = storage.dataDir;
  activeDbPath = storage.dbPath;
  activeBackupDir = storage.backupDir;
  activeLogPath = storage.logPath;

  appendLog(activeLogPath, `Starting ${APP_TITLE} v${app.getVersion()}`);
  appendLog(activeLogPath, `Node sidecar: ${paths.nodeExe}`);
  appendLog(activeLogPath, `Server entry: ${paths.serverEntry}`);
  appendLog(activeLogPath, `Database path: ${activeDbPath}`);

  const port = await findAvailablePort();
  backendPort = port;

  const sidecarEnv = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    DB_PATH: activeDbPath,
    STATIC_DIR: paths.staticDir,
    ELECTRON_DESKTOP: '1',
  };
  delete sidecarEnv.NODE_OPTIONS;

  let stderrBuffer = '';
  const child = spawn(paths.nodeExe, [paths.serverEntry], {
    cwd: paths.serverDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: sidecarEnv,
  });
  backendProcess = child;

  child.stdout.on('data', (chunk) => {
    appendLog(activeLogPath, `[stdout] ${String(chunk).trimEnd()}`);
  });
  child.stderr.on('data', (chunk) => {
    const text = String(chunk).trimEnd();
    if (stderrBuffer.length < 4000) {
      stderrBuffer = (stderrBuffer ? `${stderrBuffer}\n${text}` : text).slice(0, 4000);
    }
    appendLog(activeLogPath, `[stderr] ${text}`);
  });

  child.on('error', (err) => {
    appendLog(activeLogPath, `Backend spawn error: ${err.message}`);
  });

  child.on('exit', (code, signal) => {
    appendLog(activeLogPath, `Backend exited (code=${code}, signal=${signal || 'none'})`);
    if (!isQuitting && mainWindow && hasRevealedMain) {
      dialog.showErrorBox(
        APP_TITLE,
        `The local ERP server stopped unexpectedly (code ${code ?? 'unknown'}).\n\nPlease restart the application. Log file:\n${activeLogPath}`
      );
      app.quit();
    }
  });

  await waitForBackend(port, child, () => stderrBuffer);
  appendLog(activeLogPath, `Health check passed on http://127.0.0.1:${port}/api/health`);

  sendSplashStatus({
    state: 'loading',
    percent: 68,
    message: 'Loading Business Modules',
    detail: 'Starting Local ERP Workspace',
  });

  createMainWindow(port);
}

function startBootstrap() {
  bootstrap()
    .catch(async (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (activeLogPath) appendLog(activeLogPath, `STARTUP ERROR: ${msg}`);
      await stopBackendGracefully();

      if (splashWindow && !splashWindow.isDestroyed()) {
        sendSplashStatus({
          state: 'error',
          percent: Math.max(20, lastSplashStatus.percent),
          message: 'Startup Failed',
          detail: 'Database or server error detected',
          errorTitle: `${APP_TITLE} - Startup Failed`,
          errorDetail: `${msg}${activeLogPath ? `\n\nLog: ${activeLogPath}` : ''}`,
          hasLog: Boolean(activeLogPath && fs.existsSync(activeLogPath)),
        });
      } else {
        dialog.showErrorBox(
          `${APP_TITLE} - Startup Failed`,
          `${msg}${activeLogPath ? `\n\nDiagnostic log:\n${activeLogPath}` : ''}`
        );
        app.quit();
      }
    })
    .finally(() => {
      isBootstrapping = false;
    });
}

app.whenReady().then(() => {
  startBootstrap();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', async (event) => {
  if (isQuitting) return;
  isQuitting = true;
  if (revealFallbackTimer) {
    clearTimeout(revealFallbackTimer);
    revealFallbackTimer = null;
  }
  if (backendProcess && backendProcess.exitCode === null) {
    event.preventDefault();
    await stopBackendGracefully();
    app.exit(0);
  }
});
