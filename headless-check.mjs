// Headless smoke check: feed a recorded clip through the SDK (no camera needed).
// Usage: SMARTSPECTRA_API_KEY=... node scripts/headless-check.mjs [video.mp4]
import {
  SmartSpectraSDK,
  ProcessingStatus,
  breathingMetrics,
  cardioMetrics,
} from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';

const apiKey = process.env.SMARTSPECTRA_API_KEY;
if (!apiKey) {
  console.error('Set SMARTSPECTRA_API_KEY first.');
  process.exit(2);
}

const sdk = new SmartSpectraSDK({
  apiKey,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics],
  enableTelemetry: false,
});

let pulse = null;
let breathing = null;

sdk.on('metrics', (buf) => {
  const metrics = decodeMetrics(buf);
  const p = metrics.cardio?.pulseRate?.[0];
  const b = metrics.breathing?.rate?.[0];
  if (p && p.stable) pulse = p.value;
  if (b && b.stable) breathing = b.value;
});
sdk.on('error', (code, message, retryable) => {
  console.error(`SmartSpectra error ${code}: ${message} (retryable=${retryable})`);
  process.exitCode = 1;
});

const settled = new Promise((resolve) => {
  let started = false;
  sdk.on('processingStatus', (status) => {
    if (status === ProcessingStatus.kRunning) started = true;
    if (started && (status === ProcessingStatus.kIdle || status === ProcessingStatus.kError)) resolve();
  });
});

sdk.useFile(process.argv[2] ?? './test-assets/face.mp4');
sdk.start();
await settled;
await sdk.destroy();

console.log(`pulse=${pulse ?? 'none'} bpm, breathing=${breathing ?? 'none'} br/min`);
if (pulse === null || breathing === null) {
  console.error('FAIL: no stable pulse/breathing reading came out of the clip');
  process.exit(1);
}
console.log('OK: real readings came out of the SDK');
