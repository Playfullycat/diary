import { NextResponse } from 'next/server';
import { AiError, formatPromptForAgent } from '@/lib/ai';
import { guard } from '@/lib/auth';
import {
  getCachedCard, getCachedMeaning, lookup, lookupCardSpec, lookupMeaning, lookupMeaningSpec, saveManualCard, saveManualMeaning,
} from '@/lib/dict';
import { levelInfo } from '@/lib/level';

/** 查词：默认返回图解卡片，mode 为 meaning 时返回简短释义。 */
export async function POST(req: Request) {
  const denied = await guard(req);
  if (denied) return denied;
  const raw = await req.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const word = typeof body.word === 'string' ? body.word : '';
  const manual = body.manual === 'prompt' || body.manual === 'import' ? body.manual : null;
  try {
    if (body.mode === 'meaning') {
      if (manual === 'prompt') {
        const hit = getCachedMeaning(word);
        if (hit) return NextResponse.json({ meaning: hit });
        return NextResponse.json({ prompt: formatPromptForAgent(lookupMeaningSpec(word).spec) });
      }
      if (manual === 'import') {
        return NextResponse.json({ meaning: saveManualMeaning(word, String(body.reply ?? '')) });
      }
      return NextResponse.json({ meaning: await lookupMeaning(word) });
    }
    const refresh = body.refresh === true;
    if (manual === 'prompt') {
      if (!refresh) {
        const hit = getCachedCard(word);
        if (hit) return NextResponse.json({ card: hit });
      }
      return NextResponse.json({ prompt: formatPromptForAgent(lookupCardSpec(word, levelInfo().effective).spec) });
    }
    if (manual === 'import') {
      return NextResponse.json({ card: saveManualCard(word, String(body.reply ?? ''), refresh) });
    }
    return NextResponse.json({ card: await lookup(word, refresh) });
  } catch (e) {
    if (e instanceof AiError) return NextResponse.json({ error: e.message }, { status: manual === 'import' ? 400 : 502 });
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
