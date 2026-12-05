import { app, BrowserWindow, ipcMain, desktopCapturer, session, dialog, shell, net } from 'electron';
import { sendInstallPing } from './installPing';
import { isAbsolute, join } from 'path';
import { promises as fsp } from 'fs';
import type { FileHandle } from 'fs/promises';
import * as os from 'os';
import { autoUpdater } from 'electron-updater';
import type { MinutesSaveRequest, MinutesSaveResult } from './minutesTypes';

const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;

type UpdateStatus =
  | { kind: 'available'; version: string }
  | { kind: 'progress'; percent: number; version: string; transferred: number; total: number }
  | { kind: 'downloaded'; version: string }
  | { kind: 'error'; message: string };

function sendUpdateStatus(status: UpdateStatus): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-status', status);
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#1a1a1a',
    title: 'PikMeeting',
    icon: join(__dirname, isDev ? '../public/icon.png' : '../dist/icon.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(join(__dirname, '../dist/index.html'));
  }
}

let pendingDownloadedVersion: string | null = null;

/**
 * Compare two SemVer strings. Returns >0 if a>b, <0 if a<b, 0 if equal.
 * Only handles "x.y.z" format (no pre-release tags).
 */
function compareVersions(a: string, b: string): number {
  const ap = a.split('.').map((n) => parseInt(n, 10) || 0);
  const bp = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((ap[i] ?? 0) > (bp[i] ?? 0)) return 1;
    if ((ap[i] ?? 0) < (bp[i] ?? 0)) return -1;
  }
  return 0;
}

/**
 * Clean up update files left by electron-updater after a successful install.
 * Files in the pending/ folder with version <= current app version are stale
 * and can be safely deleted to free disk space (~80MB per file).
 *
 * Cache locations vary by app.name; we try both common candidates.
 */
async function cleanupOldUpdateFiles(): Promise<void> {
  if (process.platform !== 'win32') return;
  const localAppData =
    process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    join(localAppData, `${app.name}-updater`, 'pending'),
    join(localAppData, 'company-meeting-updater', 'pending'),
    // Legacy (pre-PikMeeting rebrand) and current product-name variants.
    join(localAppData, 'CompanyMeeting-updater', 'pending'),
    join(localAppData, 'PikMeeting-updater', 'pending'),
  ];

  const currentVersion = app.getVersion();
  const seen = new Set<string>();

  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    try {
      const entries = await fsp.readdir(dir);
      let removedCount = 0;
      let removedBytes = 0;
      for (const entry of entries) {
        const match = entry.match(/Setup-(\d+\.\d+\.\d+)\.exe(\.blockmap)?$/i);
        if (!match) continue;
        const fileVersion = match[1];
        if (compareVersions(fileVersion, currentVersion) > 0) continue;
        const filePath = join(dir, entry);
        try {
          const stat = await fsp.stat(filePath);
          await fsp.unlink(filePath);
          removedCount += 1;
          removedBytes += stat.size;
          console.log('[cleanup] removed', entry);
        } catch (err) {
          console.warn('[cleanup] could not remove', entry, err);
        }
      }
      if (removedCount > 0) {
        const mb = (removedBytes / 1024 / 1024).toFixed(1);
        console.log(`[cleanup] freed ${mb} MB (${removedCount} files) from ${dir}`);
      }
    } catch {
      // Directory doesn't exist or unreadable; skip silently.
    }
  }
}

function setupAutoUpdater(): void {
  if (isDev) {
    console.log('[updater] dev mode, skipping auto-update');
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    console.log('[updater] checking for update...');
  });

  autoUpdater.on('update-available', (info) => {
    console.log('[updater] update available:', info.version);
    sendUpdateStatus({ kind: 'available', version: info.version });
  });

  autoUpdater.on('update-not-available', () => {
    console.log('[updater] up to date');
  });

  autoUpdater.on('error', (err) => {
    const message = err?.message ?? String(err);
    console.error('[updater] error:', message);
    sendUpdateStatus({ kind: 'error', message });
  });

  autoUpdater.on('download-progress', (p) => {
    console.log(`[updater] download progress: ${Math.round(p.percent)}%`);
    sendUpdateStatus({
      kind: 'progress',
      percent: p.percent,
      version: '',
      transferred: p.transferred,
      total: p.total,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    console.log('[updater] downloaded:', info.version);
    pendingDownloadedVersion = info.version;
    sendUpdateStatus({ kind: 'downloaded', version: info.version });
  });

  // Check 3 seconds after launch so the window is fully loaded first
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((err) => {
      console.error('[updater] check failed:', err?.message ?? err);
    });
  }, 3000);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = ['media', 'display-capture', 'audioCapture'];
    callback(allowed.includes(permission));
  });

  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      desktopCapturer.getSources({ types: ['screen', 'window'] }).then((sources) => {
        if (sources.length === 0) {
          callback({});
          return;
        }
        callback({ video: sources[0] });
      });
    },
    { useSystemPicker: true }
  );

  createWindow();
  setupAutoUpdater();

  // Clean up old update files left behind by previous auto-updates.
  // Delayed so it doesn't compete with startup work.
  setTimeout(() => {
    cleanupOldUpdateFiles().catch((err) => {
      console.warn('[cleanup] failed:', err);
    });
  }, 8000);

  // Anonymous install counter (packaged builds only unless forced for testing).
  if (app.isPackaged || process.env.PM_PING_FORCE === '1') {
    setTimeout(() => {
      sendInstallPing({
        userDataDir: app.getPath('userData'),
        appVersion: app.getVersion(),
        url: process.env.PM_PING_URL || 'https://meet-sig.jcseo.workers.dev/api/ping',
        fetchImpl: (u, init) => net.fetch(u, init),
        osText: (process.platform === 'win32' ? 'Windows' : process.platform) + ' ' + os.release(),
      }).catch(() => {});
    }, 10000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // Best-effort: if the window closed while a recording was still open,
  // close the file handle so the partial recording isn't left dangling.
  void closeActiveRecordingHandle();
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('get-screen-sources', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 180 },
  });
  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    thumbnail: s.thumbnail.toDataURL(),
  }));
});

ipcMain.handle('open-mic-settings', async () => {
  if (process.platform === 'win32') {
    await shell.openExternal('ms-settings:privacy-microphone');
  } else if (process.platform === 'darwin') {
    await shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
    );
  } else {
    await shell.openExternal('https://support.google.com/chrome/answer/2693767');
  }
});

ipcMain.handle('apply-update', async () => {
  if (!pendingDownloadedVersion) {
    console.warn('[updater] apply-update called but no pending download');
    return;
  }
  console.log('[updater] quitAndInstall (silent) for v' + pendingDownloadedVersion);
  // Defer slightly so the IPC reply is returned to the renderer before quit.
  // Args: isSilent=true (no installer wizard), isForceRunAfter=true (auto-relaunch).
  setTimeout(() => autoUpdater.quitAndInstall(true, true), 200);
});

// ---------------------------------------------------------------------------
// Meeting recording: the renderer records into ~1s MediaRecorder chunks and
// streams each one here to append to disk (never held entirely in renderer
// memory — a 1-hour meeting would otherwise be hundreds of MB to ~1GB).
// Only one recording is supported at a time (one meeting window per app).
// ---------------------------------------------------------------------------

function defaultRecordingDir(): string {
  return join(os.homedir(), 'Downloads', 'PikMeeting');
}

let activeRecordingHandle: FileHandle | null = null;
let activeRecordingPath: string | null = null;

async function closeActiveRecordingHandle(): Promise<void> {
  if (!activeRecordingHandle) return;
  try {
    await activeRecordingHandle.close();
  } catch (err) {
    console.warn('[recording] close on cleanup failed', err);
  }
  activeRecordingHandle = null;
  activeRecordingPath = null;
}

ipcMain.handle('recording-get-default-folder', async () => defaultRecordingDir());

ipcMain.handle(
  'recording-choose-folder',
  async (_event, currentDir?: string): Promise<string | null> => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: currentDir || defaultRecordingDir(),
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  }
);

ipcMain.handle(
  'recording-start',
  async (
    _event,
    payload: { dir: string; fileName: string }
  ): Promise<
    | { ok: true; filePath: string }
    | { ok: false; error: 'permission' | 'unknown'; message: string }
  > => {
    // Defensive: a previous recording should always have been closed via
    // recording-stop, but never leak/overwrite a still-open handle.
    await closeActiveRecordingHandle();

    const { dir, fileName } = payload;
    const filePath = join(dir, fileName);
    try {
      await fsp.mkdir(dir, { recursive: true });
      const handle = await fsp.open(filePath, 'w');
      activeRecordingHandle = handle;
      activeRecordingPath = filePath;
      return { ok: true, filePath };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const kind: 'permission' | 'unknown' =
        code === 'EACCES' || code === 'EPERM' || code === 'EROFS' ? 'permission' : 'unknown';
      const message = err instanceof Error ? err.message : String(err);
      console.error('[recording] start failed', err);
      return { ok: false, error: kind, message };
    }
  }
);

ipcMain.handle(
  'recording-chunk',
  async (_event, chunk: ArrayBuffer): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!activeRecordingHandle) {
      return { ok: false, message: 'no active recording' };
    }
    try {
      await activeRecordingHandle.write(Buffer.from(chunk));
      return { ok: true };
    } catch (err) {
      console.error('[recording] chunk write failed', err);
      await closeActiveRecordingHandle();
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, message };
    }
  }
);

ipcMain.handle(
  'recording-stop',
  async (): Promise<{ ok: true; filePath: string } | { ok: false; message: string }> => {
    if (!activeRecordingHandle || !activeRecordingPath) {
      return { ok: false, message: 'no active recording' };
    }
    const filePath = activeRecordingPath;
    try {
      await activeRecordingHandle.close();
      activeRecordingHandle = null;
      activeRecordingPath = null;
      return { ok: true, filePath };
    } catch (err) {
      activeRecordingHandle = null;
      activeRecordingPath = null;
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, message };
    }
  }
);

ipcMain.handle('recording-open-folder', async (_event, filePath: string) => {
  shell.showItemInFolder(filePath);
});

// ---------------------------------------------------------------------------
// Meeting minutes (회의록): the renderer sends the finished minutes as plain data
// (MinutesExport); the main process builds the .xlsx (minutesExcel.ts) and writes it
// without ever overwriting an existing file ("name (2).xlsx", ...). Nothing about the
// minutes is stored by the app itself — the file is the only copy it makes.
// Folder picking / "open folder" reuse recording-choose-folder / recording-open-folder.
// ---------------------------------------------------------------------------

/** 다운로드\PikMeeting\회의록 — 녹화와 같은 기본 폴더 아래 «회의록» */
function defaultMinutesDir(): string {
  return join(defaultRecordingDir(), '회의록');
}

// exceljs takes seconds to load (hundreds of modules), so it is NOT imported at startup: the
// minutes module is loaded on first use. The renderer asks for the default folder when the
// minutes panel opens, so that call warms the module up in the background.
let minutesModule: Promise<typeof import('./minutesExcel')> | null = null;
function loadMinutesModule(): Promise<typeof import('./minutesExcel')> {
  if (!minutesModule) minutesModule = import('./minutesExcel');
  return minutesModule;
}

ipcMain.handle('minutes-get-default-folder', async (): Promise<string> => {
  loadMinutesModule().catch((err) => {
    console.warn('[minutes] warm-up failed', err instanceof Error ? err.message : err);
    minutesModule = null; // allow a retry at save time
  });
  return defaultMinutesDir();
});

ipcMain.handle('minutes-save', async (_event, req: MinutesSaveRequest): Promise<MinutesSaveResult> => {
  try {
    const { saveMinutesFile } = await loadMinutesModule();
    return await saveMinutesFile(req, defaultMinutesDir());
  } catch (err) {
    minutesModule = null;
    console.error('[minutes] save failed', err instanceof Error ? err.message : err);
    return { ok: false, message: '엑셀 저장 기능을 불러오지 못했습니다. 앱을 다시 실행한 뒤 시도해 주세요.' };
  }
});

ipcMain.handle('minutes-open-file', async (_event, filePath: string): Promise<void> => {
  // Renderer-supplied path → only open an existing absolute .xlsx file (never run arbitrary files).
  if (typeof filePath !== 'string' || !isAbsolute(filePath) || !/\.xlsx$/i.test(filePath)) return;
  try {
    await fsp.access(filePath);
  } catch {
    return;
  }
  const err = await shell.openPath(filePath);
  if (err) console.warn('[minutes] openPath failed:', err);
});
