// Sounds are made in the browser and speech uses the phone's own voice,
// so there is nothing to download.
const MUTE_KEY = "wa_cashbook_mute";
export const isMuted = () => { try { return localStorage.getItem(MUTE_KEY) === "1"; } catch { return false; } };
export function setMuted(m) {
  try { localStorage.setItem(MUTE_KEY, m ? "1" : "0"); } catch { /* ignore */ }
  if (m) globalThis.speechSynthesis?.cancel();
}

let ctx = null;
function tone(freq, at, length) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = ctx || new AC();
  if (ctx.state === "suspended") ctx.resume();
  const osc = ctx.createOscillator(), gain = ctx.createGain(), t = ctx.currentTime + at;
  osc.type = "triangle";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.14, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length);
}

const TUNES = { coin: [988, 1319], level: [523, 659, 784, 1047], spend: [392, 294] };

export function cheer(tune, words) {
  if (isMuted()) return;
  try {
    TUNES[tune]?.forEach((f, i) => tone(f, i * 0.09, 0.22));
    const synth = window.speechSynthesis;
    if (!synth || !words) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(words);
    const voices = synth.getVoices();
    u.voice = voices.find((v) => v.lang === "en-ZA") || voices.find((v) => v.lang?.startsWith("en")) || null;
    u.rate = 1.05;
    u.pitch = 1.15;
    synth.speak(u);
  } catch { /* sound is a bonus, never block saving */ }
}
