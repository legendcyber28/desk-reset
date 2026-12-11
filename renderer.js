'use strict';

// Desk Reset renderer.
// Reads pulse + breathing rate from the SmartSpectra SDK, shows them, and runs
// a 60 second guided breathing reset that is paced from the measured rate.

const {
  SmartSpectraSDK,
  ValidationCode,
  breathingMetrics,
  cardioMetrics,
} = require('@smartspectra/node-sdk/renderer');
const { decodeMetrics } = require('@smartspectra/node-sdk/messages');

const $ = (id) => document.getElementById(id);

const ui = {
  consent: $('screen-consent'),
  key: $('screen-key'),
  app: $('screen-app'),
  keyInput: $('key-input'),
  keyNote: $('key-note'),
  preview: $('preview'),
  cameraHint: $('camera-hint'),
  breathingValue: $('breathing-value'),
  breathingSub: $('breathing-sub'),
  pulseValue: $('pulse-value'),
  pulseSub: $('pulse-sub'),
  validation: $('validation'),
  btnStart: $('btn-start'),
  btnStop: $('btn-stop'),
  btnReset: $('btn-reset'),
  btnReset30: $('btn-reset-30'),
  pacer: $('pacer'),
  pacerCircle: $('pacer-circle'),
  pacerText: $('pacer-text'),
  pacerCount: $('pacer-count'),
  summary: $('summary'),
};

const state = {
  demo: null,
  sdk: null,
  running: false,
  breathing: [],      // { value, at }
  pulse: [],
  fastSince: null,
  pacer: null,
  lastBreathing: null,
  lastPulse: null,
};

function show(screen) {
  for (const s of [ui.consent, ui.key, ui.app]) s.hidden = s !== screen;
}

// ---------------------------------------------------------------- config

async function boot() {
  const { hasKey } = await window.deskReset.hasKey();
  show(ui.consent);
  ui.consent.dataset.hasKey = hasKey ? '1' : '0';

  const demo = await window.deskReset.demoMode();
  if (demo.demo) {
    state.demo = { clip: demo.clip };
    document.querySelector('.tagline').textContent =
      'demo mode: a recorded clip runs through the SDK, not a live webcam';
    window.deskReset.onDemoReading((reading) => {
      if (reading.error) {
        ui.validation.textContent = `SDK error ${reading.error}`;
        ui.validation.className = 'hint warn';
        return;
      }
      ingest({ breathing: { rate: reading.br ? [reading.br] : [] }, cardio: { pulseRate: reading.pr ? [reading.pr] : [] } });
    });
  }
}

$('btn-consent').addEventListener('click', async () => {
  if (ui.consent.dataset.hasKey === '1') {
    show(ui.app);
  } else {
    show(ui.key);
    ui.keyInput.focus();
  }
});

$('btn-quit').addEventListener('click', () => window.close());

$('btn-save-key').addEventListener('click', async () => {
  const value = ui.keyInput.value.trim();
  if (value.length < 10) {
    ui.keyNote.textContent = 'That looks too short for an API key.';
    return;
  }
  const { hasKey } = await window.deskReset.saveKey(value);
  ui.keyInput.value = '';
  ui.keyNote.textContent = hasKey ? 'Saved on this machine.' : 'Could not save the key.';
  if (hasKey) setTimeout(() => show(ui.app), 350);
});

$('btn-clear-key').addEventListener('click', async () => {
  await window.deskReset.clearKey();
  ui.keyNote.textContent = 'Key removed from this machine.';
});

// ---------------------------------------------------------------- sdk

function ensureSdk(apiKey) {
  if (state.sdk) return state.sdk;
  state.sdk = new SmartSpectraSDK({
    apiKey,
    requestedMetrics: [...breathingMetrics, ...cardioMetrics],
    // Privacy: no session summaries or readiness reports leave this machine.
    enableTelemetry: false,
  });
  wireEvents(state.sdk);
  return state.sdk;
}

function wireEvents(sdk) {
  sdk.on('processingStatus', (st) => console.log('[desk-reset] processingStatus', st));
  sdk.on('streamAvailable', (stream) => {
    ui.preview.srcObject = stream;
    ui.preview.play().catch(() => {});
    ui.cameraHint.textContent = 'Camera live. Nothing is recorded.';
  });

  sdk.on('validationStatus', (code, _ts, hint) => {
    const label =
      code === ValidationCode.kOk ? 'Reading looks good. Keep still.' :
      code === ValidationCode.kCameraTuning ? (hint || 'Adjusting to the light.') :
      (hint || 'Move into better light, face and chest in frame.');
    ui.validation.textContent = label;
    ui.validation.className = 'hint ' + (
      code === ValidationCode.kOk ? 'ok' :
      code === ValidationCode.kCameraTuning ? 'warn' : ''
    );
  });

  sdk.on('metrics', (buf) => {
    let metrics;
    try {
      metrics = decodeMetrics(buf);
    } catch (err) {
      console.log('[desk-reset] decode failed', String(err));
      return;
    }
    console.log('[desk-reset] metrics', JSON.stringify({
      br: metrics.breathing?.rate?.[0] ?? null,
      pr: metrics.cardio?.pulseRate?.[0] ?? null,
    }).slice(0, 400));
    ingest(metrics);
  });

  sdk.on('error', (code, message, retryable) => {
    ui.validation.textContent = `SDK error ${code}: ${message}${retryable ? ' (retryable)' : ''}`;
    ui.validation.className = 'hint warn';
  });
}

function ingest(metrics) {
  const now = Date.now();
  const br = metrics.breathing?.rate?.[0];
  const pr = metrics.cardio?.pulseRate?.[0];

  if (br && Number.isFinite(br.value)) {
    state.breathing.push({ value: br.value, at: now });
    state.lastBreathing = br;
    if ((br.stable || state.lastPulse?.stable) && ui.btnReset.disabled) {
      ui.btnReset.disabled = false;
      ui.btnReset30.disabled = false;
      ui.btnReset.textContent = 'Start 60 second reset';
      ui.cameraHint.textContent = 'Camera live. Nothing is recorded.';
    }
    ui.breathingValue.textContent = br.value.toFixed(1);
    ui.breathingSub.textContent = br.stable
      ? `steady read, confidence ${Math.round(br.confidence)}%`
      : `settling, confidence ${Math.round(br.confidence)}%`;
    maybeSuggestReset(br, now);
  }

  if (pr && Number.isFinite(pr.value)) {
    state.pulse.push({ value: pr.value, at: now });
    state.lastPulse = pr;
    ui.pulseValue.textContent = Math.round(pr.value);
    ui.pulseSub.textContent = pr.stable
      ? `steady read, confidence ${Math.round(pr.confidence)}%`
      : `settling, confidence ${Math.round(pr.confidence)}%`;
    if (pr.stable && ui.btnReset.disabled) {
      ui.btnReset.disabled = false;
      ui.btnReset30.disabled = false;
      ui.btnReset.textContent = 'Start 60 second reset';
      ui.cameraHint.textContent = 'Camera live. Nothing is recorded.';
    }
  }

  // Keep the in-memory window short. Nothing is written anywhere.
  const cutoff = now - 5 * 60 * 1000;
  state.breathing = state.breathing.filter((s) => s.at >= cutoff);
  state.pulse = state.pulse.filter((s) => s.at >= cutoff);
}

function maybeSuggestReset(br, now) {
  if (state.pacer) return;
  const fast = br.value >= 18;
  if (fast && !state.fastSince) state.fastSince = now;
  if (!fast) state.fastSince = null;
  if (fast && state.fastSince && now - state.fastSince > 12000 && !ui.btnReset.disabled) {
    ui.btnReset.textContent = 'Breathing looks fast. Start 60 second reset';
  }
}

async function start() {
  const cfg = await window.deskReset.getKey();
  if (!cfg.apiKey) {
    show(ui.key);
    return;
  }
  if (state.demo) {
    ui.validation.textContent = 'Demo mode: playing the recorded clip through the SDK...';
    ui.validation.className = 'hint';
    ui.preview.src = state.demo.clip;
    ui.preview.loop = true;
    ui.preview.muted = true;
    ui.preview.play().catch(() => {});
    await window.deskReset.startDemo();
    state.running = true;
    ui.btnStart.disabled = true;
    ui.btnStop.disabled = false;
    ui.btnReset.disabled = true;
    ui.btnReset30.disabled = true;
    ui.btnReset.textContent = 'Warming up: first read takes about a minute';
    ui.cameraHint.textContent = 'Demo clip playing. Readings come from the clip.';
    ui.summary.hidden = true;
    return;
  }

  const sdk = ensureSdk(cfg.apiKey);
  ui.validation.textContent = 'Starting the camera...';
  ui.validation.className = 'hint';
  try {
    await sdk.start();
    state.running = true;
    ui.btnStart.disabled = true;
    ui.btnStop.disabled = false;
    // The first steady reading takes about a minute (metrics arrive over the
    // SDK's remote pipeline), so the reset stays locked until one lands.
    ui.btnReset.disabled = true;
    ui.btnReset30.disabled = true;
    ui.btnReset.textContent = 'Warming up: first read takes about a minute';
    ui.cameraHint.textContent = 'Camera live. Sit still while the first reading comes in.';
    ui.summary.hidden = true;
  } catch (err) {
    ui.validation.textContent = `Could not start: ${err?.message || err}`;
    ui.validation.className = 'hint warn';
  }
}

async function stop() {
  if (state.demo) {
    await window.deskReset.stopDemo();
    state.running = false;
    ui.btnStart.disabled = false;
    ui.btnStop.disabled = true;
    ui.btnReset.disabled = true;
    ui.btnReset30.disabled = true;
    ui.cameraHint.textContent = 'Demo clip stopped';
    ui.preview.pause();
    ui.preview.removeAttribute('src');
    ui.preview.load();
    stopPacer();
    return;
  }
  if (!state.sdk) return;
  await state.sdk.stop();
  if (state.sdk.destroy) state.sdk.destroy();
  state.sdk = null;
  state.running = false;
  ui.btnStart.disabled = false;
  ui.btnStop.disabled = true;
  ui.btnReset.disabled = true;
  ui.btnReset30.disabled = true;
  ui.cameraHint.textContent = 'Camera off';
  ui.preview.srcObject = null;
  stopPacer();
}

ui.btnStart.addEventListener('click', start);
ui.btnStop.addEventListener('click', stop);
ui.btnReset.addEventListener('click', () => startPacer(60000));
ui.btnReset30.addEventListener('click', () => startPacer(30000));

// ---------------------------------------------------------------- pacer

function averageBreathing(fromMs, toMs) {
  const window = state.breathing.filter((s) => s.at >= fromMs && s.at <= toMs);
  if (!window.length) return null;
  return window.reduce((sum, s) => sum + s.value, 0) / window.length;
}

function startPacer(durationMs = 60000) {
  if (state.pacer) return;
  const before = averageBreathing(Date.now() - 60000, Date.now());
  // Pace at 6 breaths a minute, or 5 if the measured rate is well above that.
  const perMinute = (state.lastBreathing?.value ?? 16) >= 20 ? 5 : 6;
  const inhale = Math.round(60000 / perMinute / 2);
  const exhale = 60000 / perMinute - inhale;

  const startedAt = Date.now();
  const duration = durationMs;

  ui.pacer.hidden = false;
  ui.summary.hidden = true;
  state.pacer = { startedAt, duration, before };

  const tick = () => {
    const elapsed = Date.now() - startedAt;
    const left = Math.max(0, Math.ceil((duration - elapsed) / 1000));
    ui.pacerCount.textContent = String(left);

    const cycleMs = inhale + exhale;
    const inCycle = elapsed % cycleMs;
    const breathingIn = inCycle < inhale;
    ui.pacerText.textContent = breathingIn ? 'Breathe in' : 'Breathe out';
    const progress = breathingIn
      ? inCycle / inhale
      : 1 - (inCycle - inhale) / exhale;
    const scale = 0.62 + 0.38 * progress;
    ui.pacerCircle.style.transform = `scale(${scale.toFixed(3)})`;
    ui.pacerCircle.style.transitionDuration = `${breathingIn ? inhale : exhale}ms`;

    if (elapsed >= duration) {
      finishPacer();
      return;
    }
    state.pacer.raf = requestAnimationFrame(tick);
  };
  tick();
}

function stopPacer() {
  if (!state.pacer) return;
  cancelAnimationFrame(state.pacer.raf);
  state.pacer = null;
  ui.pacer.hidden = true;
}

function finishPacer() {
  const { before } = state.pacer;
  cancelAnimationFrame(state.pacer.raf);
  state.pacer = null;
  ui.pacer.hidden = true;

  const after = averageBreathing(Date.now() - 20000, Date.now());
  const rows = [];
  rows.push(`<h2>Reset done</h2>`);
  rows.push('<div class="row">');
  rows.push(`<div>Before: <b>${before ? before.toFixed(1) : '--'}</b> br/min</div>`);
  rows.push(`<div>Now: <b>${after ? after.toFixed(1) : '--'}</b> br/min</div>`);
  if (before && after) {
    const diff = before - after;
    rows.push(`<div>Change: <b>${diff >= 0 ? '-' : '+'}${Math.abs(diff).toFixed(1)}</b> br/min</div>`);
  }
  rows.push('</div>');
  rows.push('<p class="fineprint">A single reading is not a trend. Watch it across a few days, not one minute.</p>');
  ui.summary.innerHTML = rows.join('');
  ui.summary.hidden = false;
}

boot();
