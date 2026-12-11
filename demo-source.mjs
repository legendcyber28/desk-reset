// Demo source: plays a recorded clip through the SmartSpectra SDK in plain Node
// and prints decoded readings as JSON lines on stdout.
// Used by `npm run demo`, which forwards them to the app window.
import { SmartSpectraSDK, breathingMetrics, cardioMetrics } from '@smartspectra/node-sdk';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';

const clip = process.argv[2];
if (!clip) {
  console.error('usage: node demo-source.mjs <clip.mp4>');
  process.exit(2);
}

const sdk = new SmartSpectraSDK({
  apiKey: process.env.SMARTSPECTRA_API_KEY,
  requestedMetrics: [...breathingMetrics, ...cardioMetrics],
  enableTelemetry: false,
});

sdk.on('metrics', (buf) => {
  let m;
  try {
    m = decodeMetrics(buf);
  } catch {
    return;
  }
  const br = m.breathing?.rate?.[0] ?? null;
  const pr = m.cardio?.pulseRate?.[0] ?? null;
  if (br || pr) process.stdout.write(JSON.stringify({ br, pr }) + '\n');
});

sdk.on('error', (code, message) => {
  process.stdout.write(JSON.stringify({ error: `${code}: ${message}` }) + '\n');
});

sdk.useFile(clip);
sdk.start();
