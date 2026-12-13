import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AiError } from './ai';
import { DATA_DIR } from './db';
import { allSettings } from './settings';

/**
 * AI 语音：调用 OpenAI 兼容的 /audio/speech 接口合成 MP3。
 * 合成过的句子存在 data/tts 里，同一句话只花一次钱。
 */

const CACHE_DIR = path.join(DATA_DIR, 'tts');
const MAX_FILES = 3000;
const g = globalThis as unknown as { __diaryTtsPending?: Map<string, Promise<Buffer>> };
const pending = (g.__diaryTtsPending ??= new Map<string, Promise<Buffer>>());

export interface TtsOverride {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  voice?: string;
}

export function ttsConfig(override?: TtsOverride) {
  const s = allSettings();
  const shareAi = s.ai_protocol === 'openai';
  const rawBase = override && override.baseUrl !== undefined ? override.baseUrl : s.tts_base_url;
  const rawModel = override && override.model !== undefined ? override.model : s.tts_model;
  const rawVoice = override && override.voice !== undefined ? override.voice : s.tts_voice;
  const rawKey = override?.apiKey ? override.apiKey : s.tts_api_key;
  return {
    baseUrl: (rawBase || (shareAi ? s.ai_base_url : '') || 'https://api.openai.com/v1').trim().replace(/\/+$/, ''),
    apiKey: (rawKey || (shareAi ? s.ai_api_key : '') || '').trim(),
    model: (rawModel || 'gpt-4o-mini-tts').trim(),
    voice: (rawVoice || 'alloy').trim(),
  };
}

function prune() {
  const files = fs.readdirSync(CACHE_DIR).map((f) => ({ f, t: fs.statSync(path.join(CACHE_DIR, f)).mtimeMs }));
  if (files.length <= MAX_FILES) return;
  files.sort((a, b) => a.t - b.t);
  for (const { f } of files.slice(0, files.length - MAX_FILES)) fs.rmSync(path.join(CACHE_DIR, f), { force: true });
}

export async function synthesize(text: string, override?: TtsOverride, opts: { bypassCache?: boolean } = {}) {
  const cfg = ttsConfig(override);
  if (!cfg.apiKey) throw new AiError('还没有填写 AI 语音的密钥。AI 接口不是 OpenAI 兼容协议时，需要在"发音"里单独填写。');
  if (opts.bypassCache) return fetchAudio(text, cfg);
  const file = path.join(CACHE_DIR, crypto.createHash('sha256').update(`${cfg.baseUrl}|${cfg.model}|${cfg.voice}|${text}`).digest('hex') + '.mp3');
  if (fs.existsSync(file)) return fs.readFileSync(file);
  let job = pending.get(file);
  if (!job) {
    job = fetchAudio(text, cfg, file).finally(() => pending.delete(file));
    pending.set(file, job);
  }
  return job;
}

async function fetchAudio(text: string, cfg: ReturnType<typeof ttsConfig>, file?: string) {
  const call = async (url: string) => {
    try {
      return await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, voice: cfg.voice, input: text, response_format: 'mp3' }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new AiError(`连不上语音接口：${(e as Error).message}`);
    }
  };
  const isAudio = (r: Response) => r.ok && /audio|octet-stream/.test(r.headers.get('content-type') ?? '');
  let res = await call(`${cfg.baseUrl}/audio/speech`);
  // 地址没写 /v1 时（有的中转聊天接口不需要），再补上 /v1 试一次
  if (!isAudio(res) && !/\/v1$/.test(cfg.baseUrl)) {
    const firstStatus = res.status;
    const firstHtml = (res.headers.get('content-type') ?? '').includes('html');
    const retry = await call(`${cfg.baseUrl}/v1/audio/speech`);
    if (isAudio(retry) || firstStatus === 404 || firstHtml) {
      void res.body?.cancel().catch(() => {});
      res = retry;
    } else {
      void retry.body?.cancel().catch(() => {});
    }
  }
  const type = res.headers.get('content-type') ?? '';
  if (!isAudio(res)) {
    let body = '';
    try {
      body = (await res.text()).slice(0, 200);
    } catch {
      // 忽略读取错误体失败，保留状态码提示
    }
    if (res.status === 404 || type.includes('html')) {
      throw new AiError('这个服务商或中转站不支持 AI 语音（没有 /audio/speech 接口）。可以在"发音"里单独填一个支持的地址和密钥，比如 OpenAI 官方。');
    }
    if (res.status === 401 || res.status === 403) throw new AiError(`语音接口密钥无效或没有权限（${res.status}）。${body}`);
    throw new AiError(`语音接口返回错误（${res.status}），模型或声音名称可能不对。${body}`);
  }
  let data: Buffer;
  try {
    data = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new AiError(`语音接口传输中断：${(e as Error).message}`);
  }
  if (data.length < 100) throw new AiError('语音接口返回的音频是空的');
  if (file) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(file, data);
    prune();
  }
  return data;
}
