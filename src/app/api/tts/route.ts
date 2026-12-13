import { NextResponse } from 'next/server';
import { AiError } from '@/lib/ai';
import { guard } from '@/lib/auth';
import { TTS_MAX_CHARS } from '@/lib/shared';
import { synthesize } from '@/lib/tts';

/** AI 语音：{ text, test? } → MP3。test 里可以带上还没保存的设置，用来试听 */
export async function POST(req: Request) {
  const denied = await guard(req);
  if (denied) return denied;
  const raw = await req.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return NextResponse.json({ error: '没有要朗读的内容' }, { status: 400 });
  if (text.length > TTS_MAX_CHARS) return NextResponse.json({ error: `一次最多朗读 ${TTS_MAX_CHARS} 个字符` }, { status: 400 });
  const isTest = !!(body.test && typeof body.test === 'object');
  const t = isTest ? (body.test as Record<string, unknown>) : null;
  const pick = (k: string) => (t && typeof t[k] === 'string' ? (t[k] as string).trim() : undefined);
  try {
    const override = t
      ? {
          baseUrl: pick('tts_base_url')?.replace(/\/+$/, ''),
          apiKey: pick('tts_api_key') || undefined,
          model: pick('tts_model'),
          voice: pick('tts_voice'),
        }
      : undefined;
    const data = await synthesize(text, override, { bypassCache: isTest });
    return new NextResponse(new Uint8Array(data), {
      headers: { 'content-type': 'audio/mpeg', 'cache-control': isTest ? 'no-store' : 'private, max-age=86400' },
    });
  } catch (e) {
    const status = e instanceof AiError ? 502 : 500;
    return NextResponse.json({ error: (e as Error).message }, { status });
  }
}
