# Desk Reset

A tiny desktop app that turns your webcam into a 60-second breathing reset.

It reads two live signals through the [Presage SmartSpectra SDK](https://smartspectra.presagetech.com/docs) — **pulse rate** and **breathing rate** — shows them on screen, then paces you through six slow breaths a minute for one minute. At the end it shows your before and after numbers side by side.

Built for the [Presage SmartSpectra SDK Challenge: Round Two](https://dev.to/challenges/presage-2026-12-09) (Best Accessibility or Wellbeing Use).

![Desk Reset main screen](screenshot-app.png)

## Why

I work a support queue. Most days the tense part is not one ticket, it is the twenty minutes after a bad one. Every breathing app I tried wanted an account, a subscription, or my data on a server. This one is a single window: consent, camera on, breathe, close. Nothing leaves the laptop.

## What it does

1. **Consent screen first.** Nothing turns on until you read what happens to the video and click continue.
2. **Live readouts.** Pulse (bpm) and breathing rate (br/min) with a confidence check — a number only shows once the SDK calls it stable.
3. **The pacer.** A circle that grows on the inhale and shrinks on the exhale, six breaths a minute, sixty seconds.
4. **Before/after.** Your first stable reading and your last one, so you can see whether the minute did anything.

## Requirements

- Node.js 20 or newer
- A webcam
- A free SmartSpectra API key: sign up at <https://physiology.presagetech.com>, then copy the key from the dashboard. The free tier includes about 50 minutes of measurement.

## Setup

```bash
git clone https://github.com/legendcyber28/desk-reset.git
cd desk-reset
npm install
npm start          # bundles the renderer, then launches the app
```

The first screen asks for the API key. It is stored locally in the app's data folder (`config.json`, file mode `0600`) and nowhere else.

### Demo mode (no webcam)

```bash
npm run demo     # plays ./demo-clip.mp4 through the SDK instead of a camera
```

The clip runs through a small Node process (`demo-source.mjs`) that feeds the same SDK pipeline, and the readings it produces drive the same UI a camera would. It exists because the machine this was built on has no webcam, and it is how the recorded demo video was made. Put any 30-60 second, well-lit, mostly still face clip at `demo-clip.mp4` in the repo root (clips are gitignored). The tagline in the window says "demo mode" so nobody mistakes it for a live camera.

### Headless check (no camera needed)

The SDK can play a recorded clip through the same pipeline as a live camera, which is how this repo proves the integration works in CI:

```bash
SMARTSPECTRA_API_KEY=your_key node headless-check.mjs ./test-assets/face.mp4
```

Put a 30–60 second clip of a well-lit, mostly still face at `test-assets/face.mp4` (clips are gitignored). The script exits non-zero if no stable pulse or breathing reading comes out.

## Consent and data handling

This is the section the challenge asks every submission to state plainly. Here is exactly what happens.

**Camera.** The camera turns on only after you click "I understand, continue" on the consent screen, and only when you press Start. Pressing Stop releases it immediately; closing the window does the same.

**Where the video goes.** Nowhere. Frames go from the camera into the SmartSpectra SDK running in this process on this machine. They are not uploaded, not recorded to disk, not saved as screenshots, and not passed to any other process. There is no cloud model and no AI service in the loop.

**What is stored.** Only your API key, in `config.json` inside Electron's user-data folder with mode `0600`. Pulse and breathing numbers live in memory for the length of a session and disappear when you stop or close the app. No history, no database, no logs of readings.

**What leaves the machine.** One kind of call: the SDK authenticates your API key with Presage. Raw frames and measured values are not part of it.

**SDK telemetry is turned off.** The SmartSpectra SDK can send aggregate session summaries and device-readiness diagnostic reports to Presage, and it defaults to on. Desk Reset sets `enableTelemetry: false` in the SDK options, so none of that is sent. (If you fork this and flip that flag, Presage's [telemetry and privacy page](https://smartspectra.presagetech.com/docs/telemetry-and-privacy) describes what would be collected: SDK build, OS and device model, session shape, throughput counts, validation-state counts, and free-text diagnostic messages that can contain paths. No frames and no vitals.)

**Sharing and retention.** Nothing is shared with third parties, nothing is sold, and there is no retention because nothing is kept. Uninstalling the app and deleting its data folder removes the only stored item, the API key.

**Not a medical device.** Pulse and breathing readings here are for general wellness. They are not a diagnosis, not a treatment, and not accurate enough to make a health decision with. Desk Reset does not detect, monitor or treat any condition, and it never tells you what a reading means medically.

**Consent.** The app asks before the camera is used, explains each of the above in the app itself, and lets you quit at the consent screen without the camera ever turning on.

## How it is built

- **Electron** main process owns the window, the local config file, the camera permission handler and the SDK IPC bridge (`@smartspectra/node-sdk/main`).
- **Preload** exposes the SDK bridge and a three-method config bridge (`getKey`, `setKey`, `clearKey`). Context isolation stays on, `nodeIntegration` off, `sandbox` off only because the SDK preload needs Node.
- **Renderer** (`renderer.js`, bundled to `dist/renderer.bundle.js` by esbuild at every `npm start`) creates the SDK with `{ apiKey, requestedMetrics, enableTelemetry: false }`, listens for `metrics`, `validationStatus` and `error`, and runs the pacer on a timestamped tick so a slow frame does not stretch the minute.
- **CSP** in `index.html` is `default-src 'self'`; the window refuses any navigation away from the local file and opens nothing.

## Known limits

- One person, one face, decent light. If the SDK cannot get a stable read it says so instead of guessing.
- Linux/macOS/Windows all work through the SDK's native runtime; I tested on Linux.
- No session history by design, so there is nothing to compare across days.

## License

MIT.
