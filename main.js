'use strict';

// Desk Reset - a tiny desktop breathing coach.
// Main process: window, local config, and the SmartSpectra IPC bridge.

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

const CONFIG_PATH = () => path.join(app.getPath('userData'), 'config.json');

function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH(), 'utf8');
    const parsed = JSON.parse(raw);
    return { apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '' };
  } catch {
    return { apiKey: '' };
  }
}

function writeConfig(next) {
  const safe = { apiKey: String(next.apiKey || '').trim() };
  fs.mkdirSync(path.dirname(CONFIG_PATH()), { recursive: true });
  fs.writeFileSync(CONFIG_PATH(), JSON.stringify(safe, null, 2), { mode: 0o600 });
  return { apiKey: safe.apiKey };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 980,
    height: 760,
    minWidth: 860,
    minHeight: 640,
    backgroundColor: '#0e1116',
    title: 'Desk Reset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The SDK preload needs a Node-capable preload context; isolation stays on.
      sandbox: false,
    },
  });

  if (process.env.DESK_RESET_FAKE_KEY) writeConfig({ apiKey: process.env.DESK_RESET_FAKE_KEY });

  if (process.env.DESK_RESET_LOG) {
    const logPath = process.env.DESK_RESET_LOG;
    fs.writeFileSync(logPath, '');
    win.webContents.on('console-message', (_e, level, message) => {
      fs.appendFileSync(logPath, `${message}\n`);
    });
  }

  bindSmartSpectraIpc(win);

  // Camera permission is granted only to our own page.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const allowed = permission === 'media' && wc.getURL().startsWith('file://');
    callback(allowed);
  });

  win.loadFile('index.html');

  // Screenshot harness for automated UI checks: DESK_RESET_SHOT=/path.png npm start
  if (process.env.DESK_RESET_SHOT || process.env.DESK_RESET_CLICK) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const steps = (process.env.DESK_RESET_CLICK || '').split(',').filter(Boolean);
        for (const sel of steps) {
          if (sel.startsWith('wait:')) {
            await new Promise((r) => setTimeout(r, Number(sel.slice(5)) || 1000));
            continue;
          }
          await win.webContents.executeJavaScript(
            `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) el.click(); return !!el; })()`,
          ).catch(() => false);
          await new Promise((r) => setTimeout(r, 500));
        }
        if (process.env.DESK_RESET_RECORD) {
          // Record with CDP screencast: JPEG frames at a steady rate, no X11 capture needed.
          const dir = process.env.DESK_RESET_RECORD;
          const totalMs = Number(process.env.DESK_RESET_RECORD_MS || 90000);
          fs.mkdirSync(dir, { recursive: true });
          const dbg = win.webContents.debugger;
          dbg.attach('1.3');
          let n = 0;
          let done = false;
          const startedAt = Date.now();
          dbg.on('message', async (_e, method, params) => {
            if (method !== 'Page.screencastFrame' || done) return;
            try {
              fs.writeFileSync(
                path.join(dir, `${String(n++).padStart(5, '0')}.jpg`),
                Buffer.from(params.data, 'base64'),
              );
            } catch (err) {
              console.error('[desk-reset] frame failed', err);
            }
            try { dbg.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }); } catch {}
            if (Date.now() - startedAt > totalMs) {
              done = true;
              try { await dbg.sendCommand('Page.stopScreencast'); } catch {}
              console.log(`[desk-reset] captured ${n} frames`);
              app.quit();
            }
          });
          await dbg.sendCommand('Page.enable');
          await dbg.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 80, maxWidth: 980, maxHeight: 733, everyNthFrame: 1 });
          // Later clicks, e.g. DESK_RESET_CLICK_LATER="60000:#btn-reset-30"
          for (const item of (process.env.DESK_RESET_CLICK_LATER || '').split(',').filter(Boolean)) {
            const [ms, sel] = item.split(':');
            setTimeout(() => {
              win.webContents.executeJavaScript(
                `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) el.click(); return !!el; })()`,
              ).catch(() => false);
            }, Number(ms) || 0);
          }
          return;
        }

        if (!process.env.DESK_RESET_SHOT) return;
        try {
          const image = await win.webContents.capturePage();
          fs.writeFileSync(process.env.DESK_RESET_SHOT, image.toPNG());
        } catch (err) {
          console.error('[desk-reset] screenshot failed', err);
        }
        app.quit();
      }, Number(process.env.DESK_RESET_SHOT_DELAY || 1500));
    });
  }

  // This app renders one local page. No remote navigation, no popups.
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  return win;
}

ipcMain.handle('config:get', () => {
  const cfg = readConfig();
  return { hasKey: Boolean(cfg.apiKey) };
});

ipcMain.handle('config:save', (_event, payload) => {
  const saved = writeConfig(payload || {});
  return { hasKey: Boolean(saved.apiKey) };
});

ipcMain.handle('config:key', () => readConfig());

ipcMain.handle('config:clear', () => {
  writeConfig({ apiKey: '' });
  return { hasKey: false };
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
