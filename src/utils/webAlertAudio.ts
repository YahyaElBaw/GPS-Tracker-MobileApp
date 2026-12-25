import { AlertSoundId } from './alertSettings';

let audioCtx: AudioContext | null = null;
let activeTtsAudio: HTMLAudioElement | null = null;
let alarmInterval: ReturnType<typeof setInterval> | null = null;
let alarmTimeout: ReturnType<typeof setTimeout> | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  return audioCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  offset: number,
  dur: number,
  type: OscillatorType = 'sine',
  peak = 0.34,
  endFreq?: number,
) {
  const now = ctx.currentTime + offset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(peak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.02);
}

export async function playWebAlert(sound: AlertSoundId, ttsUrl?: string): Promise<void> {
  const ctx = getCtx();
  if (ctx) {
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // ignore
      }
    }
    switch (sound) {
      case 'radar':
        playTone(ctx, 1180, 0, 0.12, 'sine', 0.32);
        playTone(ctx, 1180, 0.18, 0.12, 'sine', 0.32);
        playTone(ctx, 1480, 0.36, 0.22, 'sine', 0.36);
        break;
      case 'bell':
        playTone(ctx, 880, 0, 0.35, 'triangle', 0.36);
        playTone(ctx, 1320, 0.06, 0.35, 'sine', 0.24);
        break;
      case 'siren':
        playTone(ctx, 740, 0, 0.18, 'square', 0.18, 980);
        playTone(ctx, 740, 0.24, 0.18, 'square', 0.18, 980);
        break;
      case 'engine':
        playTone(ctx, 140, 0, 0.28, 'sawtooth', 0.16, 320);
        playTone(ctx, 523.25, 0.26, 0.22, 'triangle', 0.28);
        break;
      case 'voice':
      case 'chime':
      default:
        playTone(ctx, 523.25, 0, 0.18, 'sine', 0.32);
        playTone(ctx, 783.99, 0.15, 0.28, 'sine', 0.36);
        break;
    }
  }

  if (ttsUrl && typeof window !== 'undefined') {
    setTimeout(() => {
      try {
        if (activeTtsAudio) {
          activeTtsAudio.pause();
          activeTtsAudio.currentTime = 0;
        }
        const audio = new Audio(ttsUrl);
        audio.volume = 1;
        activeTtsAudio = audio;
        void audio.play().catch(() => {});
      } catch {
        // ignore
      }
    }, 650);
  }
}

export function stopWebAlertAlarm(): void {
  if (alarmInterval) {
    clearInterval(alarmInterval);
    alarmInterval = null;
  }
  if (alarmTimeout) {
    clearTimeout(alarmTimeout);
    alarmTimeout = null;
  }
  if (activeTtsAudio) {
    try {
      activeTtsAudio.pause();
      activeTtsAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeTtsAudio = null;
  }
}

export function startWebAlertAlarm(sound: AlertSoundId, ttsUrl?: string, durationMs = 10000): void {
  stopWebAlertAlarm();
  void playWebAlert(sound, ttsUrl);
  alarmInterval = setInterval(() => {
    void playWebAlert(sound, undefined);
  }, 2500);
  alarmTimeout = setTimeout(() => {
    stopWebAlertAlarm();
  }, durationMs);
}
