const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { createSimLink } = require('./simLink.cjs');
const { createStore } = require('./store.cjs');
const { createMobileServer } = require('./mobileServer.cjs');
const os = require('os');

let mainWindow = null;

// Live link to the simulator (SimConnect). Switched on and off from the map; read-only.
const simLink = createSimLink({
  // node-simconnect is loaded only when the link is switched on, so a missing library never stops the app from starting
  loadLib: () => import('node-simconnect'),
  emit: (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  },
  log: (msg, err) => console.error(`[SimConnect] ${msg}`, err && err.message ? err.message : err || ''),
});

const fromMainWindow = (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);

// Test if the local Vite dev server is running
function checkDevServer(url) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(url);
      const req = http.get(
        {
          hostname: parsed.hostname,
          port: parsed.port || 3000,
          path: '/',
          timeout: 1000,
        },
        (res) => {
          resolve(res.statusCode >= 200 && res.statusCode < 400);
        }
      );
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    } catch {
      resolve(false);
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 880,
    minWidth: 960,
    minHeight: 650,
    title: 'Military Flight Desk for MSFS',
    backgroundColor: '#0f172a',
    show: true,
    center: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false, // Allows fetch to read local JSON files (airports.json, runways.json) under file://
      preload: path.join(__dirname, 'preload.cjs'),
    },
    autoHideMenuBar: true,
  });

  // Open external links in user's default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Hotkey F12 or Ctrl+Shift+I to toggle DevTools if needed
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  // Log any load failure to console for quick diagnostics
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error(`[Electron] Failed to load ${validatedURL}: ${errorDescription} (${errorCode})`);
  });

  // Smart URL loader:
  // 1. If DEV_SERVER_URL is explicitly set, use it.
  // 2. Otherwise check if localhost:3000 (Vite) is running.
  // 3. Otherwise fall back to local dist/index.html.
  const targetDevUrl = process.env.DEV_SERVER_URL || 'http://localhost:3000';
  const distPath = path.join(__dirname, '../dist/index.html');

  // Security: a packaged app must never load whatever happens to listen on localhost:3000,
  // because this window exposes file-saving IPC. The dev server is only used when running unpackaged.
  const devServerCheck = app.isPackaged ? Promise.resolve(false) : checkDevServer(targetDevUrl);

  devServerCheck.then((isDevServerLive) => {
    if (!mainWindow) return;

    if (isDevServerLive) {
      console.log(`[Electron] Connected to live Vite dev server at ${targetDevUrl}`);
      mainWindow.loadURL(targetDevUrl);
    } else if (fs.existsSync(distPath)) {
      console.log(`[Electron] Loading production build from ${distPath}`);
      mainWindow.loadFile(distPath);
    } else if (!app.isPackaged) {
      console.warn(`[Electron] Dev server offline and dist/index.html not found. Loading ${targetDevUrl}...`);
      mainWindow.loadURL(targetDevUrl);
    } else {
      console.error(`[Electron] Production build not found at ${distPath}`);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ==================== IPC HANDLERS ====================

// Native OS Save File Dialog Window Popup
ipcMain.handle('sim:save-file-dialog', async (event, { defaultFilename, content, extension, filterName }) => {
  if (!mainWindow) return { canceled: true };

  const ext = extension || 'pln';
  const result = await dialog.showSaveDialog(mainWindow, {
    title: `Save Flight Plan (${ext.toUpperCase()})`,
    defaultPath: defaultFilename,
    filters: [
      { name: filterName || 'Flight Plan File', extensions: [ext] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  try {
    fs.writeFileSync(result.filePath, content, 'utf-8');
    return {
      success: true,
      filePath: result.filePath,
      filename: path.basename(result.filePath),
    };
  } catch (err) {
    return {
      success: false,
      error: err.message,
    };
  }
});

// Native OS Save PDF Dialog Window Popup
ipcMain.handle('sim:save-pdf-dialog', async (event, { defaultFilename, pdfBase64 }) => {
  if (!mainWindow) return { canceled: true };

  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Kneeboard PDF',
    defaultPath: defaultFilename,
    filters: [
      { name: 'PDF Documents', extensions: ['pdf'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  try {
    const buffer = Buffer.from(pdfBase64, 'base64');
    fs.writeFileSync(result.filePath, buffer);
    return {
      success: true,
      filePath: result.filePath,
      filename: path.basename(result.filePath),
    };
  } catch (err) {
    return {
      success: false,
      error: err.message,
    };
  }
});

// Reveal file in File Explorer / Finder
ipcMain.handle('sim:show-item', async (event, filePath) => {
  if (filePath && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return { success: true };
  }
  return { success: false, error: 'File not found' };
});

// ==================== LIBRARY (saved missions, flight history) ====================
// Kept as files in the application's own data folder; the pilot does not choose a place.
let libraryStore = null;
const getLibrary = () => {
  if (!libraryStore) libraryStore = createStore({ root: path.join(app.getPath('userData'), 'library'), fs, path });
  return libraryStore;
};

// Every call answers { ok: true, ... } or { ok: false, error }, and only the app window may ask
const libraryCall = (fn) => (event, ...args) => {
  if (!fromMainWindow(event)) return { ok: false, error: 'Not allowed' };
  try {
    return { ok: true, ...fn(...args) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Failed' };
  }
};
ipcMain.handle('library:list', libraryCall((kind) => ({ items: getLibrary().list(kind) })));
ipcMain.handle('library:read', libraryCall((kind, id) => ({ data: getLibrary().read(kind, id) })));
ipcMain.handle('library:write', libraryCall((kind, id, meta, data) => (getLibrary().write(kind, id, meta, data), {})));
ipcMain.handle('library:remove', libraryCall((kind, id) => (getLibrary().remove(kind, id), {})));

// ==================== MOBILE PAGE (a phone on the same network) ====================
// A read-only web page for a phone: map, live numbers, next waypoints. Off until the pilot starts it from the app.
let mobileServer = null;
const mobileKeyFile = () => path.join(app.getPath('userData'), 'mobile-key.json');
const getMobile = () => {
  if (!mobileServer) {
    mobileServer = createMobileServer({
      http,
      fs,
      path,
      os,
      // The web build of the app: the mobile page is part of it
      staticDir: path.join(__dirname, '..', 'dist'),
      loadToken: () => {
        try {
          return JSON.parse(fs.readFileSync(mobileKeyFile(), 'utf8')).key;
        } catch {
          return null;
        }
      },
      saveToken: (key) => {
        try {
          fs.writeFileSync(mobileKeyFile(), JSON.stringify({ key }), 'utf8');
        } catch (err) {
          console.error('[Mobile] could not keep the key', err && err.message);
        }
      },
      onChange: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mobile:status', status);
      },
      log: (msg) => console.log(`[Mobile] ${msg}`),
    });
  }
  return mobileServer;
};

const mobileCall = (fn) => async (event) => {
  if (!fromMainWindow(event)) return { ok: false, error: 'Not allowed' };
  try {
    return { ok: true, status: await fn() };
  } catch (err) {
    const code = err && err.code;
    return { ok: false, error: code === 'EADDRINUSE' ? 'No free port found (8787 and the next 20 are in use).' : err && err.message ? err.message : 'Failed' };
  }
};
ipcMain.handle('mobile:start', mobileCall(() => getMobile().start()));
ipcMain.handle('mobile:stop', mobileCall(() => getMobile().stop()));
ipcMain.handle('mobile:status', mobileCall(() => getMobile().status()));
ipcMain.handle('mobile:new-key', mobileCall(() => getMobile().newToken()));
ipcMain.on('mobile:plan', (event, plan) => {
  if (fromMainWindow(event) && mobileServer) mobileServer.setPlan(plan);
});
ipcMain.on('mobile:state', (event, state) => {
  if (fromMainWindow(event) && mobileServer) mobileServer.setState(state);
});

// Switch the live simulator link on or off; returns its status
ipcMain.handle('sim:link-enable', (event, on) => {
  if (!fromMainWindow(event)) return { status: 'off', detail: '' };
  simLink.setEnabled(on === true);
  return simLink.getStatus();
});

ipcMain.handle('sim:link-status', (event) => {
  if (!fromMainWindow(event)) return { status: 'off', detail: '' };
  return simLink.getStatus();
});

// ==================== AUTO UPDATE ====================

// Checks GitHub Releases for a newer version, downloads it in the background and asks before installing.
// Only the installed (NSIS) app can update itself: the portable .exe and unpackaged runs are skipped.
// Every failure (no internet, no release yet, missing module) is ignored so the app always starts normally.
function setupAutoUpdate() {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;

  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (err) {
    console.error('Auto-update unavailable:', err && err.message);
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false; // never install without asking
  autoUpdater.logger = null;

  let asked = false;
  autoUpdater.on('error', (err) => {
    console.error('Auto-update error:', err && err.message);
  });
  autoUpdater.on('update-downloaded', (info) => {
    if (asked) return;
    asked = true;
    dialog
      .showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
        type: 'info',
        title: 'Update ready',
        message: `Military Flight Desk ${info.version} is ready to install.`,
        detail: 'Restart now to finish the update, or choose Later and you will be asked again next time you start the app.',
        buttons: ['Restart now', 'Later'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      .then(({ response }) => {
        if (response === 0) autoUpdater.quitAndInstall();
      })
      .catch(() => {});
  });

  // Wait a few seconds so the check never slows down start-up.
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 5000);
}

// ==================== APP LIFECYCLE ====================

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdate();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  simLink.dispose();
  if (mobileServer) void mobileServer.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
