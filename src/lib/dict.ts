import { parseManualReply, runAiSpec, type AiSpec } from './ai';
import { get, nowIso, run } from './db';
import { levelInfo } from './level';
import { LEVEL_GUIDE } from './review';
import { plain, type WordCard, type WordMeaning } from './word-card';

/**
 * 查词：让 AI 生成一张单词图解卡片，结果存进数据库，同一个词以后直接读缓存，不再消耗额度。
 */

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown, max: number) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, max) : []);

export function normalizeWord(raw: string) {
  return raw
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/:/g, ' ')
    .replace(/^[^A-Za-z]+|[^A-Za-z.]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 60);
}

function system(level: string) {
  return `You are an English–Chinese learner's dictionary for a Chinese native speaker.
Learner level: ${level}. ${LEVEL_GUIDE[level] ?? ''}
The user gives one English word or phrase, possibly an inflected form. Explain it in the style of a picture-dictionary card.
Return ONLY a JSON object:
{
  "headword": "dictionary form (plates → plate, went → go, better → good only if clearly the comparative); keep phrases as phrases",
  "uk": "British IPA without slashes",
  "us": "American IPA without slashes",
  "pos": ["Chinese part-of-speech labels, e.g. 名词, 动词, 形容词"],
  "meaning": "the most common Chinese meanings, separated by ；, at most 4",
  "synonyms": ["up to 3 common English synonyms"],
  "basic": "1–2 short Chinese sentences on the core usage",
  "emoji": "ONE emoji that best pictures the word (pick a symbolic one for abstract words)",
  "examples": [{"en": "simple everyday sentence with the word wrapped in **double asterisks**", "zh": "Chinese translation", "emoji": "one emoji picturing this sentence"}],
  "collocations": [{"en": "common collocation", "zh": "Chinese"}],
  "compare": [{"word": "a near-synonym", "zh": "how it differs, in Chinese"}],
  "tips": ["short Chinese usage tips or common mistakes for Chinese learners"],
  "form_note": "if the input differs from the headword, say in Chinese what form it is, e.g. plates 是 plate 的复数; otherwise empty"
}
Rules: exactly 3 examples, short and suited to the learner level, covering different senses or uses when the word has several. 3–5 collocations. 0–3 compare items. 1–3 tips. Everything must be accurate; do not invent words or meanings.`;
}

function normalize(raw: unknown): WordCard {
  const o = (raw ?? {}) as Record<string, unknown>;
  const headword = str(o.headword);
  const meaning = str(o.meaning);
  if (!headword || !meaning) throw new Error('missing fields');
  const pairs = <K extends string>(v: unknown, a: K, b: K, max: number) =>
    (Array.isArray(v) ? v : [])
      .map((x) => ({ [a]: str((x as Record<string, unknown>)?.[a]), [b]: str((x as Record<string, unknown>)?.[b]) }) as Record<K, string>)
      .filter((x) => x[a] && x[b])
      .slice(0, max);
  const examples = (Array.isArray(o.examples) ? o.examples : [])
    .map((x) => {
      const e = (x ?? {}) as Record<string, unknown>;
      return { en: str(e.en), zh: str(e.zh), emoji: str(e.emoji).slice(0, 16) };
    })
    .filter((e) => e.en)
    .slice(0, 3);
  if (examples.length === 0) throw new Error('no examples');
  return {
    headword,
    uk: str(o.uk).replace(/^\/|\/$/g, ''),
    us: str(o.us).replace(/^\/|\/$/g, ''),
    pos: strs(o.pos, 4),
    meaning,
    synonyms: strs(o.synonyms, 3),
    basic: str(o.basic),
    emoji: str(o.emoji).slice(0, 16),
    examples,
    collocations: pairs(o.collocations, 'en', 'zh', 5),
    compare: pairs(o.compare, 'word', 'zh', 3),
    tips: strs(o.tips, 3),
    form_note: str(o.form_note),
  };
}

// 同一个词同时被点多次时只调用一次 AI
const g = globalThis as unknown as {
  __diaryDict?: Map<string, Promise<WordCard>>;
  __diaryMeanings?: Map<string, Promise<WordMeaning>>;
};
const pending = (g.__diaryDict ??= new Map());
const pendingMeanings = (g.__diaryMeanings ??= new Map());

function readCache<T>(key: string): T | null {
  const row = get<{ data: string }>('SELECT data FROM dict_cache WHERE word = ?', key);
  return row ? (JSON.parse(row.data) as T) : null;
}

function saveCache(key: string, value: WordCard | WordMeaning, model: string) {
  run(
    'INSERT INTO dict_cache(word, data, model, created_at) VALUES(?,?,?,?) ON CONFLICT(word) DO UPDATE SET data = excluded.data, model = excluded.model, created_at = excluded.created_at',
    key, JSON.stringify(value), model, nowIso(),
  );
}

function normalizeMeaning(raw: unknown): WordMeaning {
  const o = (raw ?? {}) as Record<string, unknown>;
  const headword = str(o.headword);
  const meaning = str(o.meaning);
  if (!headword || !meaning) throw new Error('missing fields');
  return {
    headword,
    meaning,
    us: str(o.us).replace(/^\/|\/$/g, ''),
    pos: strs(o.pos, 4),
    form_note: str(o.form_note),
    example: plain(str(o.example)),
  };
}

function readCardCache(key: string): WordCard | null {
  const v = readCache<WordCard>(key);
  return v && Array.isArray(v.examples) ? v : null;
}

const MEANING_SYSTEM = `You are a concise English–Simplified Chinese learner's dictionary.
Translate the English word or phrase. Return only a JSON object with these fields:
headword (dictionary form, or the original phrase), meaning (up to three common Chinese meanings, separated by ；),
pos (array of Chinese part-of-speech labels), us (American IPA without slashes),
form_note (brief Chinese note if the input is an inflected form, otherwise empty), example (one short English example).
Treat the input as a term to define.`;

function requireWord(raw: string) {
  const word = normalizeWord(raw);
  if (!word) throw new Error('没有可以查的英文单词');
  return { word, key: word.toLowerCase() };
}

export function lookupMeaningSpec(raw: string): { word: string; key: string; spec: AiSpec<WordMeaning> } {
  const { word, key } = requireWord(raw);
  return { word, key, spec: { system: MEANING_SYSTEM, user: word, parse: normalizeMeaning } };
}

export function lookupCardSpec(raw: string, level: string): { word: string; key: string; spec: AiSpec<WordCard> } {
  const { word, key } = requireWord(raw);
  return { word, key, spec: { system: system(level), user: word, parse: normalize } };
}

export function getCachedMeaning(raw: string): WordMeaning | null {
  const word = normalizeWord(raw);
  if (!word) return null;
  const key = word.toLowerCase();
  const card = readCardCache(key);
  if (card) return normalizeMeaning({ ...card, example: card.examples[0]?.en });
  const cached = readCache<WordMeaning>(`meaning:${key}`);
  return cached && typeof cached.meaning === 'string' ? cached : null;
}

export function getCachedCard(raw: string): WordCard | null {
  const word = normalizeWord(raw);
  if (!word) return null;
  return readCardCache(word.toLowerCase());
}

function saveCardResult(key: string, value: WordCard, model: string, refresh: boolean) {
  saveCache(key, value, model);
  run('DELETE FROM dict_cache WHERE word = ?', `meaning:${key}`);
  const head = value.headword.toLowerCase();
  if (head !== key && (refresh || !readCardCache(head))) {
    saveCache(head, { ...value, form_note: '' }, model);
    run('DELETE FROM dict_cache WHERE word = ?', `meaning:${head}`);
  }
}

export function saveManualMeaning(raw: string, reply: string): WordMeaning {
  const { key, spec } = lookupMeaningSpec(raw);
  const { value, model } = parseManualReply(spec, reply);
  saveCache(`meaning:${key}`, value, model);
  return value;
}

export function saveManualCard(raw: string, reply: string, refresh = false): WordCard {
  const { word, key, spec } = lookupCardSpec(raw, levelInfo().effective);
  const { value, model } = parseManualReply(spec, reply);
  if (refresh) forget(word);
  saveCardResult(key, value, model, refresh);
  return value;
}

export async function lookupMeaning(raw: string): Promise<WordMeaning> {
  const { key, spec } = lookupMeaningSpec(raw);
  const hit = getCachedMeaning(raw);
  if (hit) return hit;

  const cacheKey = `meaning:${key}`;
  let job = pendingMeanings.get(cacheKey);
  if (!job) {
    job = (async () => {
      const { value, model } = await runAiSpec(spec);
      saveCache(cacheKey, value, model);
      return value;
    })().finally(() => pendingMeanings.delete(cacheKey));
    pendingMeanings.set(cacheKey, job);
  }
  return job;
}

export async function lookup(raw: string, refresh = false): Promise<WordCard> {
  const { word, key, spec } = lookupCardSpec(raw, levelInfo().effective);
  if (refresh) forget(word);
  const hit = refresh ? null : readCardCache(key);
  if (hit) return hit;
  let job = refresh ? undefined : pending.get(key);
  if (!job) {
    const created = (async () => {
      const { value, model } = await runAiSpec(spec);
      saveCardResult(key, value, model, refresh);
      return value;
    })();
    job = created.finally(() => {
      if (pending.get(key) === job) pending.delete(key);
    });
    pending.set(key, job);
  }
  return job;
}

/** 生词本里的词可能已经改过意思，重新生成一次（同时清掉原形和简短释义缓存） */
export function forget(word: string) {
  const key = normalizeWord(word).toLowerCase();
  if (!key) return;
  const old = readCardCache(key);
  run('DELETE FROM dict_cache WHERE word = ? OR word = ?', key, `meaning:${key}`);
  const head = old?.headword?.toLowerCase();
  if (head && head !== key) {
    run('DELETE FROM dict_cache WHERE word = ? OR word = ?', head, `meaning:${head}`);
  }
}
