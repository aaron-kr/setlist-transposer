// Key and tempo detection in the background. Same code as the server uses (analyze.js).
import { detectKey, detectTempo } from './analyze.js';

onmessage = e => {
  const k = detectKey(e.data, 11025), t = detectTempo(e.data, 11025);
  postMessage({
    key: { tonic: k.tonic, mode: k.mode, name: k.name, confidence: Number(k.confidence.toFixed(2)), alternatives: k.alternatives },
    tempo: { bpm: t.bpm, half: t.half, double: t.double, confidence: t.confidence },
    beats: t.beats,
  });
};
