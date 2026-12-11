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

// ------------------------------------------------------------------ demo mode
// `npm run demo` plays a recorded clip through the same SDK pipeline instead of
// a camera, for machines with no webcam and for the recorded demo video.
const DEMO_CLIP = process.env.DESK_RESET_DEMO || '';
let demoSdk = null;

function registerDemoIpc(win) {
  ipcMain.handle('demo:mode', () => {
    console.log('[demo] mode queried, clip=', DEMO_CLIP);
    return { demo: Boolean(DEMO_CLIP), clip: DEMO_CLIP ? 'demo-clip.mp4' : '' };
  });
  ipcMain.handle('demo:start', async () => {
    console.log('[demo] start requested, clip=', DEMO_CLIP);
    if (!DEMO_CLIP) return { started: false };
    // Electron's bundled libraries fight the SDK's native video decoder, so the
    // clip runs through a plain Node child process and the readings come back
    // as JSON lines.
    const { spawn } = require('child_process');
    const cfg = readConfig();
    try {
    demoSdk = spawn(process.env.DESK_RESET_NODE || 'node', [path.join(__dirname, 'demo-source.mjs'), DEMO_CLIP], {
      cwd: __dirname,
      env: { ...process.env, SMARTSPECTRA_API_KEY: cfg.apiKey },
    });
    console.log('[demo-source] spawned pid', demoSdk.pid, 'node=', process.env.DESK_RESET_NODE || 'node');
    let buf = '';
    demoSdk.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          win.webContents.send('demo:reading', JSON.parse(line));
        } catch {}
      }
    });
    demoSdk.on('error', (err) => console.log('[demo-source] spawn error', String(err)));
    demoSdk.stderr.on('data', (chunk) => console.log('[demo-source]', chunk.toString().trim().slice(0, 200)));
    demoSdk.stdout.on('close', () => console.log('[demo-source] stdout closed'));
    demoSdk.on('exit', (code) => console.log('[demo-source] exited', code));
    } catch (err) {
      console.log('[demo-source] spawn threw', String(err));
      return { started: false, error: String(err) };
    }
    return { started: true };
  });
  ipcMain.handle('demo:stop', async () => {
    if (!demoSdk) return { stopped: false };
    try { demoSdk.kill(); } catch {}
    demoSdk = null;
    return { stopped: true };
  });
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
  registerDemoIpc(win);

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
          if (sel.startsWith('waitfor:')) {
            const target = sel.slice(8);
            for (let i = 0; i < 100; i++) {
              const ready = await win.webContents.executeJavaScript(
                `(() => { const el = document.querySelector(${JSON.stringify(target)}); return !!(el && !el.hidden && el.offsetParent !== null); })()`,
              ).catch(() => false);
              if (ready) break;
              await new Promise((r) => setTimeout(r, 200));
            }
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

        if (process.env.DESK_RESET_EVAL) {
          setTimeout(async () => {
            try {
              const out = await win.webContents.executeJavaScript(process.env.DESK_RESET_EVAL);
              console.log('[eval]', JSON.stringify(out));
            } catch (err) {
              console.log('[eval-error]', String(err));
            }
          }, Number(process.env.DESK_RESET_EVAL_AT || 5000));
        }

        // Click a control as soon as it becomes enabled, e.g. DESK_RESET_CLICK_WHEN="#btn-reset-30"
        if (process.env.DESK_RESET_CLICK_WHEN) {
          const sel = process.env.DESK_RESET_CLICK_WHEN;
          const poll = setInterval(async () => {
            try {
              const ok = await win.webContents.executeJavaScript(
                `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el && !el.disabled) { el.click(); return true; } return false; })()`,
              );
              if (ok) clearInterval(poll);
            } catch {}
          }, 1000);
        }

        // In-app capture: capturePage at a fixed low rate, no CDP screencast.
        if (process.env.DESK_RESET_CAPTURE) {
          const dir = process.env.DESK_RESET_CAPTURE;
          const totalMs = Number(process.env.DESK_RESET_CAPTURE_MS || 45000);
          const fps = Number(process.env.DESK_RESET_CAPTURE_FPS || 3);
          const startAfter = Number(process.env.DESK_RESET_CAPTURE_START || 0);
          fs.mkdirSync(dir, { recursive: true });
          let n = 0;
          let busy = false;
          let stop = false;
          const grab = async () => {
            if (busy || stop) return;
            busy = true;
            try {
              const img = await win.webContents.capturePage();
              fs.writeFileSync(path.join(dir, `${String(n++).padStart(5, '0')}.jpg`), img.toJPEG(80));
            } catch (err) {
              console.error('[desk-reset] frame failed', err);
            }
            busy = false;
          };
          setTimeout(() => {
            const timer = setInterval(grab, Math.max(50, Math.round(1000 / fps)));
            setTimeout(() => {
              stop = true;
              clearInterval(timer);
              setTimeout(() => {
                console.log(`[desk-reset] captured ${n} frames`);
                app.quit();
              }, 700);
            }, totalMs);
          }, startAfter);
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
