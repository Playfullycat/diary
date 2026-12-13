'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, speak } from '@/lib/client';
import type { AiMode } from '@/lib/shared';
import type { WordCard, WordMeaning } from '@/lib/word-card';
import ManualPromptModal from './ManualPromptModal';
import WordCardView from './WordCardView';

/** 在这些区域里点英文单词会弹出释义 */
const ZONE = '.en, .ex, .lookup';
/** 这些元素本身有点击用途，不拦截 */
const SKIP = 'input, textarea, select, button, a, label, [contenteditable], .no-lookup, .word-pop, .wc-modal, .mp-modal, .mp-overlay';

const cache = new Map<string, WordCard>();

function cacheCard(word: string, card: WordCard, refresh = false) {
  const key = word.toLowerCase();
  const oldHead = refresh ? cache.get(key)?.headword.toLowerCase() : undefined;
  cache.set(key, card);
  if (oldHead && oldHead !== key) cache.delete(oldHead);
  const headword = card.headword.toLowerCase();
  if (key !== headword && (refresh || !cache.has(headword))) cache.set(headword, { ...card, form_note: '' });
}

async function fetchCard(word: string, refresh = false): Promise<WordCard> {
  const key = word.toLowerCase();
  if (!refresh && cache.has(key)) return cache.get(key)!;
  const { card } = await api<{ card: WordCard }>('/api/dict', { word, refresh });
  cacheCard(word, card, refresh);
  return card;
}

/** 其它页面（比如生词本）打开图解卡片用 */
export function openWordCard(word: string) {
  window.dispatchEvent(new CustomEvent('open-word-card', { detail: word }));
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const d = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    return p ? { node: p.offsetNode, offset: p.offset } : null;
  }
  const r = d.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

const WORD_CHAR = /[A-Za-z'’-]/;

/** 找到点击位置下的英文单词，返回单词和它在屏幕上的位置 */
function wordAt(zone: Element, x: number, y: number) {
  const c = caretAt(x, y);
  if (!c || c.node.nodeType !== Node.TEXT_NODE || !zone.contains(c.node)) return null;
  const text = c.node.textContent ?? '';
  let start = c.offset;
  let end = c.offset;
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHAR.test(text[end])) end++;
  // 去掉首尾的撇号和连字符
  while (start < end && /['’-]/.test(text[start])) start++;
  while (end > start && /['’-]/.test(text[end - 1])) end--;
  const word = text.slice(start, end);
  if (!/[A-Za-z]/.test(word)) return null;
  const range = document.createRange();
  range.setStart(c.node, start);
  range.setEnd(c.node, end);
  const rect = Array.from(range.getClientRects()).find(
    (r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top && y <= r.bottom,
  );
  return rect ? { word, range, rect } : null;
}

/** 单词所在的那句话，收进生词本时当作"我的原句" */
function sentenceOf(zone: Element, hit: Range) {
  const before = document.createRange();
  before.selectNodeContents(zone);
  before.setEnd(hit.startContainer, hit.startOffset);
  const after = document.createRange();
  after.selectNodeContents(zone);
  after.setStart(hit.endContainer, hit.endOffset);
  const start = before.toString().match(/[^.!?。！？\n]*$/)?.[0] ?? '';
  const end = after.toString().match(/^[^.!?。！？\n]*[.!?。！？]*/)?.[0] ?? '';
  return (start + hit.toString() + end).replace(/\s+/g, ' ').trim();
}

interface Pop {
  word: string;
  sentence: string;
  x: number;
  top: number;
  bottom: number;
  issueId?: string;
}

interface Props {
  aiMode: AiMode;
  aiReady: boolean;
}

type ManualDictModal =
  | { kind: 'meaning'; word: string; initialPrompt?: string }
  | { kind: 'card'; word: string; refresh?: boolean; initialPrompt?: string };

export default function WordLookup({ aiMode, aiReady }: Props) {
  const useManual = aiMode === 'manual' || !aiReady;
  const [pop, setPop] = useState<Pop | null>(null);
  const [meaning, setMeaning] = useState<WordMeaning | null>(null);
  const [popPrompt, setPopPrompt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [modal, setModal] = useState<{ word: string; refresh?: boolean; preloaded?: WordCard } | null>(null);
  const [modalCard, setModalCard] = useState<WordCard | null>(null);
  const [modalError, setModalError] = useState('');
  const [manualModal, setManualModal] = useState<ManualDictModal | null>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const current = useRef(0);
  const closePop = useCallback(() => {
    current.current++;
    setPop(null);
    setPopPrompt(null);
  }, []);

  const load = useCallback(async (word: string) => {
    const request = ++current.current;
    setMeaning(null);
    setPopPrompt(null);
    setError('');
    try {
      if (useManual) {
        const res = await api<{ meaning?: WordMeaning; prompt?: string }>('/api/dict', { word, mode: 'meaning', manual: 'prompt' });
        if (current.current !== request) return;
        if (res.meaning) setMeaning(res.meaning);
        else if (res.prompt) setPopPrompt(res.prompt);
      } else {
        const result = await api<{ meaning: WordMeaning }>('/api/dict', { word, mode: 'meaning' });
        if (current.current === request) setMeaning(result.meaning);
      }
    } catch (e) {
      if (current.current === request) setError((e as Error).message);
    }
  }, [useManual]);

  // 点击英文区域里的单词
  useEffect(() => {
    function onClick(e: MouseEvent) {
      const target = e.target;
      if (!(target instanceof Element) || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (target.closest('.word-pop, .wc-modal, .mp-modal, .mp-overlay')) return;
      const zone = target.closest(ZONE);
      if (!zone || target.closest(SKIP)) {
        closePop();
        return;
      }
      // 先选中一段（比如一个短语）再点，查选中的内容
      const sel = window.getSelection();
      const selected = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      const picked = selected && zone.contains(selected.commonAncestorContainer) ? selected.toString().trim() : '';
      let word = '';
      let range: Range | null = null;
      let rect: DOMRect | null = null;
      if (selected && picked && picked.length <= 40 && /^[A-Za-z][A-Za-z\s.'’-]*$/.test(picked)) {
        word = picked.replace(/\s+/g, ' ');
        range = selected;
        rect = range.getBoundingClientRect();
      } else if (!picked) {
        const hit = wordAt(zone, e.clientX, e.clientY);
        if (hit) ({ word, range, rect } = hit);
      }
      if (!word || !range || !rect) {
        closePop();
        return;
      }
      const issueId = target.closest<HTMLElement>('mark[data-lookup-issue]')?.dataset.lookupIssue;
      if (issueId) e.preventDefault();
      setSaved('');
      setPop({ word, sentence: sentenceOf(zone, range), x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom, issueId });
      void load(word);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        closePop();
        setModal(null);
      }
    }
    function onScrollOrResize() {
      if (!document.querySelector('.mp-modal')) closePop();
    }
    function onOpen(e: Event) {
      setModal({ word: (e as CustomEvent<string>).detail });
    }
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('open-word-card', onOpen);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('open-word-card', onOpen);
    };
  }, [closePop, load]);

  // 弹框放在单词下方，放不下就放上方，左右不出屏幕
  useLayoutEffect(() => {
    if (!pop || !popRef.current) {
      setPos(null);
      return;
    }
    const w = popRef.current.offsetWidth;
    const h = popRef.current.offsetHeight;
    const left = Math.min(Math.max(8, pop.x - w / 2), window.innerWidth - w - 8);
    const below = pop.bottom + 8;
    const preferred = below + h > window.innerHeight - 8 ? pop.top - h - 8 : below;
    const top = Math.max(8, Math.min(preferred, window.innerHeight - h - 8));
    setPos({ left, top });
  }, [pop, meaning, popPrompt, error, saved]);

  useEffect(() => {
    if (!modal) return;
    if (modal.preloaded) {
      setModalCard(modal.preloaded);
      setModalError('');
      return;
    }
    let cancelled = false;
    setModalCard(null);
    setModalError('');
    if (useManual) {
      const key = modal.word.toLowerCase();
      if (!modal.refresh && cache.has(key)) {
        setModalCard(cache.get(key)!);
        return;
      }
      api<{ card?: WordCard; prompt?: string }>('/api/dict', { word: modal.word, refresh: !!modal.refresh, manual: 'prompt' })
        .then((res) => {
          if (cancelled) return;
          if (res.card) {
            cacheCard(modal.word, res.card, !!modal.refresh);
            setModalCard(res.card);
          } else if (res.prompt) {
            const { word, refresh } = modal;
            setModal(null);
            setManualModal({ kind: 'card', word, refresh, initialPrompt: res.prompt });
          }
        })
        .catch((e) => { if (!cancelled) setModalError((e as Error).message); });
    } else {
      fetchCard(modal.word, modal.refresh)
        .then((c) => { if (!cancelled) setModalCard(c); })
        .catch((e) => { if (!cancelled) setModalError((e as Error).message); });
    }
    return () => { cancelled = true; };
  }, [modal, useManual]);

  async function addToVocab(c: WordMeaning, sentence: string) {
    const request = current.current;
    try {
      const out = await api<{ existed: boolean; vocab: { kind: string } }>('/api/vocab', {
        term: c.headword,
        phonetic: c.us ? `/${c.us}/` : '',
        meaning: c.meaning,
        example: c.example,
        source_sentence: sentence,
        source_type: 'manual',
        kind: c.headword.includes(' ') ? 'phrase' : 'word',
      });
      if (current.current === request) setSaved(out.existed ? `已经在${out.vocab.kind === 'phrase' ? '搭配本' : '生词本'}里了` : `已收进${out.vocab.kind === 'phrase' ? '搭配本' : '生词本'}`);
    } catch (e) {
      if (current.current === request) setSaved((e as Error).message);
    }
  }

  return (
    <>
      {pop && (
        <div
          className="word-pop"
          ref={popRef}
          role="dialog"
          aria-label={`${pop.word} 的释义`}
          style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}
        >
          <div className="row" style={{ gap: 6 }}>
            <strong className="wp-word">{pop.word}</strong>
            {meaning?.us && meaning.headword.toLowerCase() === pop.word.toLowerCase() && <span className="muted small">/{meaning.us}/</span>}
            <button className="ghost" onClick={() => speak(pop.word)} aria-label="朗读">朗读</button>
            <span className="spacer" />
            <button className="ghost" onClick={closePop} aria-label="关闭">✕</button>
          </div>
          {!meaning && !popPrompt && !error && <p className="muted small" role="status">正在查询中文释义…</p>}
          {popPrompt && !meaning && (
            <>
              <p className="muted small" style={{ margin: '6px 0' }}>本地还没有这个词的缓存。</p>
              <div className="row" style={{ marginTop: 6 }}>
                <button className="primary" onClick={() => setManualModal({ kind: 'meaning', word: pop.word, initialPrompt: popPrompt })}>
                  复制查词提示词
                </button>
                <button onClick={() => { setModal({ word: pop.word }); closePop(); }}>查看图解</button>
              </div>
            </>
          )}
          {error && (
            <>
              <div className="banner error" style={{ margin: '6px 0' }}>{error}</div>
              <div className="row" style={{ gap: 6 }}>
                <button onClick={() => load(pop.word)}>重试</button>
                <button onClick={() => setManualModal({ kind: 'meaning', word: pop.word })}>改用复制提示词</button>
              </div>
            </>
          )}
          {meaning && (
            <>
              {meaning.form_note && <div className="muted small">{meaning.form_note}</div>}
              <p className="wp-meaning" role="status">
                {meaning.pos.length > 0 && <span className="badge">{meaning.pos.join('、')}</span>} {meaning.meaning}
              </p>
              <div className="row" style={{ marginTop: 8 }}>
                <button className="primary" onClick={() => addToVocab(meaning, pop.sentence)}>{meaning.headword.includes(' ') ? '加入搭配本' : '加入生词本'}</button>
                <button onClick={() => { setModal({ word: pop.word }); closePop(); }}>查看图解</button>
              </div>
              {saved && <p className="muted small" role="status" style={{ margin: '6px 0 0' }}>{saved}</p>}
            </>
          )}
          {pop.issueId && (
            <a
              className="small"
              href={`#${pop.issueId}`}
              onClick={(e) => {
                e.preventDefault();
                const id = pop.issueId!;
                closePop();
                window.dispatchEvent(new CustomEvent('diary-focus-issue', { detail: id }));
              }}
            >
              查看修改说明
            </a>
          )}
        </div>
      )}

      {modal && (
        <div className="wc-overlay" onClick={() => setModal(null)}>
          <div className="wc-modal" role="dialog" aria-modal="true" aria-label={`${modal.word} 图解`} onClick={(e) => e.stopPropagation()}>
            <div className="row wc-modal-bar">
              <span className="muted small">单词图解 · AI 生成，可能有误</span>
              <span className="spacer" />
              {modalCard && !useManual && (
                <button
                  className="ghost"
                  onClick={() => setModal({ word: modal.word, refresh: true })}
                >
                  重新生成
                </button>
              )}
              {modalCard && (
                <button
                  className="ghost"
                  onClick={() => {
                    const w = modal.word;
                    setModal(null);
                    setManualModal({ kind: 'card', word: w, refresh: true });
                  }}
                >
                  手动生成
                </button>
              )}
              <button className="ghost" onClick={() => setModal(null)} aria-label="关闭">✕</button>
            </div>
            {!modalCard && !modalError && <p className="muted" style={{ padding: 24 }}>正在生成「{modal.word}」的图解…</p>}
            {modalError && (
              <div style={{ padding: 16 }}>
                <div className="banner error">{modalError}</div>
                <div className="row">
                  <button onClick={() => setModal({ word: modal.word, refresh: modal.refresh })}>重试</button>
                  <button
                    onClick={() => {
                      const { word, refresh } = modal;
                      setModal(null);
                      setManualModal({ kind: 'card', word, refresh });
                    }}
                  >
                    改用复制提示词
                  </button>
                </div>
              </div>
            )}
            {modalCard && <WordCardView card={modalCard} />}
          </div>
        </div>
      )}

      {manualModal && (
        <ManualPromptModal
          title={manualModal.kind === 'meaning' ? `查词「${manualModal.word}」· 复制提示词` : `单词图解「${manualModal.word}」· 复制提示词`}
          initialPrompt={manualModal.initialPrompt}
          loadPrompt={
            manualModal.initialPrompt !== undefined
              ? undefined
              : async () => {
                  if (manualModal.kind === 'meaning') {
                    const out = await api<{ meaning?: WordMeaning; prompt?: string }>('/api/dict', {
                      word: manualModal.word,
                      mode: 'meaning',
                      manual: 'prompt',
                    });
                    if (out.meaning) {
                      setMeaning(out.meaning);
                      setPopPrompt(null);
                      setError('');
                      return null;
                    }
                    return out.prompt ?? '';
                  }
                  const out = await api<{ card?: WordCard; prompt?: string }>('/api/dict', {
                    word: manualModal.word,
                    refresh: !!manualModal.refresh,
                    manual: 'prompt',
                  });
                  if (out.card) {
                    cacheCard(manualModal.word, out.card, !!manualModal.refresh);
                    setModal({ word: manualModal.word, preloaded: out.card });
                    return null;
                  }
                  return out.prompt ?? '';
                }
          }
          onImport={async (reply) => {
            if (manualModal.kind === 'meaning') {
              const out = await api<{ meaning: WordMeaning }>('/api/dict', {
                word: manualModal.word,
                mode: 'meaning',
                manual: 'import',
                reply,
              });
              setMeaning(out.meaning);
              setPopPrompt(null);
              setError('');
              return;
            }
            const out = await api<{ card: WordCard }>('/api/dict', {
              word: manualModal.word,
              refresh: !!manualModal.refresh,
              manual: 'import',
              reply,
            });
            cacheCard(manualModal.word, out.card, !!manualModal.refresh);
            setModal({ word: manualModal.word, preloaded: out.card });
          }}
          onClose={() => setManualModal(null)}
        />
      )}
    </>
  );
}
