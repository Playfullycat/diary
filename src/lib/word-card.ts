// 单词图解卡片的数据结构（服务端和浏览器共用）

export interface WordCard {
  /** 词典形式：plates → plate，went → go；短语保持原样 */
  headword: string;
  uk: string;
  us: string;
  /** 中文词性，如 名词、动词 */
  pos: string[];
  /** 中文释义，用"；"分隔 */
  meaning: string;
  synonyms: string[];
  /** 基本用法，一两句中文 */
  basic: string;
  /** 代表这个词的 emoji，当插图用 */
  emoji: string;
  /** 例句里的目标词用 **…** 包起来 */
  examples: { en: string; zh: string; emoji: string }[];
  collocations: { en: string; zh: string }[];
  compare: { word: string; zh: string }[];
  tips: string[];
  /** 点到的词形和词典形式不同时的说明，如"plates 是 plate 的复数" */
  form_note: string;
}

export type WordMeaning = Pick<WordCard, 'headword' | 'us' | 'pos' | 'meaning' | 'form_note'> & {
  example: string;
};

/** 把 **…** 拆成普通文本和高亮片段 */
export function splitStars(text: string): { text: string; hit: boolean }[] {
  return text.split('**').map((t, i) => ({ text: t, hit: i % 2 === 1 })).filter((p) => p.text);
}

export const plain = (text: string) => text.replace(/\*\*/g, '');
