// 浏览器端发音：系统语音（免费）或 AI 语音（服务端合成）
import { plain } from './word-card';
import { TTS_MAX_CHARS } from './shared';

export type TtsEngine = 'browser' | 'ai';

export interface TtsPrefs {
  engine: TtsEngine;
  /** 选定的系统语音 voiceURI，空表示使用自动选定的声音 */
  voice: string;
  rate: number;
}

const KEY = 'tts_prefs';
const AUTO_KEY = 'tts_auto_voice';
const DEFAULT: TtsPrefs = { engine: 'browser', voice: '', rate: 0.9 };
let autoVoice = '';

export const SPEECH_STATUS_EVENT = 'diary-speech-status';

/** 发音偏好存在本机：不同设备可用的语音不一样 */
export function ttsPrefs(): TtsPrefs {
  if (typeof window === 'undefined') return DEFAULT;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<TtsPrefs>;
    return {
      engine: saved.engine === 'ai' ? 'ai' : 'browser',
      voice: typeof saved.voice === 'string' ? saved.voice : '',
      rate: typeof saved.rate === 'number' && Number.isFinite(saved.rate) ? Math.min(1.2, Math.max(0.6, saved.rate)) : DEFAULT.rate,
    };
  } catch {
    return DEFAULT;
  }
}

export function saveTtsPrefs(p: TtsPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // 浏览器禁用存储时忽略
  }
}

// macOS / iOS 自带的"搞怪"语音（唱歌、气泡、机器人），浏览器默认挑到它们就会很鬼畜
const NOVELTY =
  /\b(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Deranged|Hysterical|Fred|Junior|Ralph|Kathy|Grandma|Grandpa|Rocko|Shelley|Flo|Eddy|Reed|Sandy|eSpeak)\b/i;

/** 语音质量打分：神经网络语音 > 增强语音 > Google 在线语音 > 普通语音 */
export function voiceScore(v: SpeechSynthesisVoice) {
  const n = v.name;
  if (NOVELTY.test(n)) return -100;
  let s = 0;
  if (/natural|neural/i.test(n)) s += 50;
  if (/premium|enhanced/i.test(n)) s += 40;
  if (/^Google/i.test(n)) s += 20;
  if (/Samantha|Ava|Allison|Serena|Daniel|Karen|Moira|Tessa/i.test(n)) s += 15;
  if (/online/i.test(n)) s += 5;
  if (/^en[-_]US/i.test(v.lang)) s += 4;
  else if (/^en[-_]GB/i.test(v.lang)) s += 3;
  return s;
}

/** 本机可用的英语语音，好的在前 */
export function englishVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  return window.speechSynthesis
    .getVoices()
    .filter((v) => /^en([-_]|$)/i.test(v.lang))
    .sort((a, b) => voiceScore(b) - voiceScore(a) || a.voiceURI.localeCompare(b.voiceURI));
}

export function systemVoiceId(prefs: TtsPrefs) {
  if (prefs.voice) return prefs.voice;
  try {
    return localStorage.getItem(AUTO_KEY) ?? autoVoice;
  } catch {
    return autoVoice;
  }
}

export function resetAutomaticVoice() {
  autoVoice = '';
  try { localStorage.removeItem(AUTO_KEY); } catch { /* 浏览器禁用存储时仅保存到内存 */ }
}

function chooseVoice(prefs: TtsPrefs) {
  const id = systemVoiceId(prefs);
  const voices = englishVoices();
  if (id) return voices.find((v) => v.voiceURI === id);
  const best = voices.find((v) => voiceScore(v) >= 0);
  if (best) {
    autoVoice = best.voiceURI;
    try { localStorage.setItem(AUTO_KEY, autoVoice); } catch { /* 浏览器禁用存储时仅保存到内存 */ }
  }
  return best;
}

function waitForVoice(prefs: TtsPrefs, signal: AbortSignal) {
  return new Promise<SpeechSynthesisVoice | undefined>((resolve) => {
    const synth = window.speechSynthesis;
    function finish(voice?: SpeechSynthesisVoice) {
      clearInterval(timer);
      clearTimeout(timeout);
      synth.removeEventListener('voiceschanged', check);
      signal.removeEventListener('abort', abort);
      resolve(voice);
    }
    function check() {
      const voice = chooseVoice(prefs);
      if (voice) finish(voice);
    }
    const abort = () => finish();
    const timer = setInterval(check, 100);
    const timeout = setTimeout(() => finish(chooseVoice(prefs)), 1500);
    synth.addEventListener('voiceschanged', check);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** 长文本优先按句拆开，过长的单句也限制长度。 */
function* chunks(text: string, limit: number) {
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const sentences = Array.from(window.matchAll(/[.!?;](?=\s)|[。！？]|\n/g));
    const lastSentence = sentences.at(-1)?.index ?? -1;
    const lastSpace = window.search(/\s\S*$/);
    const split = lastSentence >= limit / 2 ? lastSentence + 1 : lastSpace > 0 ? lastSpace : limit;
    yield rest.slice(0, split).trimEnd();
    rest = rest.slice(split).trimStart();
  }
  if (rest) yield rest;
}

let lastBrowserCancel = -Infinity;
let currentUtterance: SpeechSynthesisUtterance | null = null;

function browserPart(text: string, voice: SpeechSynthesisVoice, rate: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const u = new SpeechSynthesisUtterance(text);
    currentUtterance = u;
    const synth = window.speechSynthesis;
    function finish(error?: Error) {
      if (currentUtterance === u) currentUtterance = null;
      u.onend = null;
      u.onerror = null;
      signal.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve();
    }
    function cancel() {
      finish();
      lastBrowserCancel = performance.now();
      synth.cancel();
    }
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = rate;
    u.onend = () => finish();
    u.onerror = (e) => finish(new Error(e.error === 'not-allowed'
      ? '浏览器阻止了系统语音播放，请再点一次朗读。'
      : `系统语音「${voice.name}」播放失败（${e.error}）。`));
    signal.addEventListener('abort', cancel, { once: true });
    try {
      synth.speak(u);
    } catch (error) {
      finish(error as Error);
    }
  });
}

async function aiPart(text: string, rate: number, signal: AbortSignal, test?: Record<string, string>) {
  const res = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, test }),
    signal,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `AI 语音失败（${res.status}）`);
  }
  const blob = await res.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  try {
    const audio = new Audio(url);
    audio.playbackRate = Math.min(1.2, Math.max(0.7, rate / 0.9));
    await new Promise<void>((resolve, reject) => {
      function finish(error?: Error) {
        audio.onended = null;
        audio.onerror = null;
        signal.removeEventListener('abort', cancel);
        if (error) reject(error);
        else resolve();
      }
      function cancel() {
        audio.pause();
        finish();
      }
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error('浏览器无法播放返回的语音音频。'));
      signal.addEventListener('abort', cancel, { once: true });
      void audio.play().catch(() => finish(new Error('AI 语音未能播放，请再点一次朗读。')));
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

let active: AbortController | null = null;

function speechStatus(message: string) {
  window.dispatchEvent(new CustomEvent(SPEECH_STATUS_EVENT, { detail: message }));
}

async function play(text: string, prefs: TtsPrefs, test?: Record<string, string>) {
  stopSpeaking();
  speechStatus('');
  const controller = new AbortController();
  active = controller;
  const { signal } = controller;
  try {
    if (prefs.engine === 'ai') {
      for (const part of chunks(text, TTS_MAX_CHARS)) {
        signal.throwIfAborted();
        await aiPart(part, prefs.rate, signal, test);
      }
    } else {
      if (!window.speechSynthesis) throw new Error('这个浏览器不支持系统语音。');
      const voice = chooseVoice(prefs) ?? await waitForVoice(prefs, signal);
      signal.throwIfAborted();
      if (!voice) throw new Error(systemVoiceId(prefs)
        ? '选定的英语语音当前不可用。请在发音设置中重新选择。'
        : '浏览器没有可用的英语语音。请在发音设置中选择声音。');
      // Chrome 刚取消上一段时立刻开始新一段，有时会吞掉开头。
      const pause = 80 - (performance.now() - lastBrowserCancel);
      if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause));
      for (const part of chunks(text, 155)) {
        signal.throwIfAborted();
        await browserPart(part, voice, prefs.rate, signal);
      }
    }
    return !signal.aborted;
  } catch (error) {
    if (!signal.aborted) throw error;
    return false;
  } finally {
    if (active === controller) active = null;
  }
}

/** 朗读时使用选定的引擎和声音，失败时显示错误。 */
export function speak(raw: string, prefs = ttsPrefs()) {
  const text = plain(raw).trim();
  if (!text || typeof window === 'undefined') return false;
  void play(text, prefs).catch((error: Error) => speechStatus(error.message));
  return true;
}

export function previewSpeech(text: string, prefs: TtsPrefs, test?: Record<string, string>) {
  return play(text, prefs, test);
}

export function isSpeaking() {
  return active !== null;
}

export function stopSpeaking() {
  const previous = active;
  active = null;
  previous?.abort();
}
