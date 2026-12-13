'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, isSpeaking, speak, speakable, stopSpeaking } from '@/lib/client';
import {
  ISSUE_TYPE_LABEL, PHRASE_REASON_LABEL, SEVERITY_LABEL, VOCAB_REASON_LABEL, countWords, levelLabel, locateIssueSpan, modelDisplayName,
  type AiMode, type Issue, type LevelInfo, type PhraseSuggestion, type ReviewView, type VocabSuggestion,
} from '@/lib/shared';
import ManualPromptModal from '../../ManualPromptModal';

interface Props {
  entry: { id: number; date: string; content: string; updated_at: string };
  initialReview: ReviewView | null;
  /** 打开页面时服务器上是否正在批改这篇 */
  initialReviewing: boolean;
  initialLevel: LevelInfo;
  vocabItems: { term_key: string; kind: 'word' | 'phrase' }[];
  aiMode: AiMode;
  aiReady: boolean;
  topic: { en: string; zh: string; hints: string[] };
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

interface ReviewStatus {
  reviewing: boolean;
  review?: ReviewView | null;
  level?: LevelInfo;
  error?: string | null;
}

function normKey(s: string) {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** 把原文按批改意见切成普通文字和高亮片段 */
function segment(text: string, issues: Issue[]) {
  const ranges: { start: number; end: number; idx: number }[] = [];
  let cursor = 0;
  issues.forEach((it, idx) => {
    const span = locateIssueSpan(text, it.original, cursor, ranges);
    if (!span) return;
    ranges.push({ start: span.start, end: span.end, idx });
    cursor = Math.max(cursor, span.end);
  });
  ranges.sort((a, b) => a.start - b.start);
  const parts: { text: string; idx: number | null }[] = [];
  let pos = 0;
  for (const r of ranges) {
    if (r.start > pos) parts.push({ text: text.slice(pos, r.start), idx: null });
    parts.push({ text: text.slice(r.start, r.end), idx: r.idx });
    pos = r.end;
  }
  if (pos < text.length) parts.push({ text: text.slice(pos), idx: null });
  return parts;
}

export default function EntryEditor({ entry, initialReview, initialReviewing, initialLevel, vocabItems, aiMode, aiReady, topic }: Props) {
  const router = useRouter();
  const draftKey = `diary-draft-${entry.id}`;
  const [content, setContent] = useState(entry.content);
  const [date, setDate] = useState(entry.date);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [review, setReview] = useState(initialReview);
  const [level, setLevel] = useState(initialLevel);
  const [editing, setEditing] = useState(!initialReview || initialReview.original_text !== entry.content);
  const [preview, setPreview] = useState(false);
  const [reviewing, setReviewing] = useState(initialReviewing);
  // 每次加一就向服务器问一次批改进度
  const [statusCheck, setStatusCheck] = useState(0);
  const [floating, setFloating] = useState(false);
  const [floatOpen, setFloatOpen] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'corrected' | 'polished'>('corrected');
  const [active, setActive] = useState<number | null>(null);
  const [added, setAdded] = useState(() => new Map(vocabItems.map((v) => [normKey(v.term_key), v.kind])));
  const [speaking, setSpeaking] = useState(false);
  const [manualText, setManualText] = useState<string | null>(null);
  const saved = useRef(entry.content);
  const latest = useRef(entry.content);
  latest.current = content;
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expectReviewRef = useRef(initialReviewing);
  const speakCheckRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reviewId = useRef(initialReview?.id ?? 0);
  const submitting = useRef(false);
  const origRef = useRef<HTMLDivElement>(null);
  const issuesRef = useRef<HTMLDivElement>(null);
  const floatBody = useRef<HTMLDivElement>(null);

  // 找回上次没来得及保存到服务器的草稿（优先比对服务端 updated_at，避免本机时钟慢导致误删）
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw) as { t?: number; baseUpdatedAt?: string; content: string };
      const isNewer =
        draft.baseUpdatedAt !== undefined
          ? draft.baseUpdatedAt >= entry.updated_at
          : (draft.t ?? 0) > new Date(entry.updated_at).getTime();
      if (draft.content !== entry.content && isNewer) {
        setContent(draft.content);
        setEditing(true);
      } else {
        localStorage.removeItem(draftKey);
      }
    } catch {
      // 草稿损坏就忽略
    }
    return () => {
      if (speakCheckRef.current) clearInterval(speakCheckRef.current);
      stopSpeaking();
    };
  }, [draftKey, entry.content, entry.updated_at]);

  const save = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (savingRef.current) {
      pendingSaveRef.current = true;
      return inFlightSaveRef.current ?? undefined;
    }
    if (latest.current === saved.current) {
      setSaveState('saved');
      return;
    }
    savingRef.current = true;
    const job = (async () => {
      try {
        while (true) {
          pendingSaveRef.current = false;
          const sending = latest.current;
          if (sending === saved.current) {
            localStorage.removeItem(draftKey);
            setSaveState('saved');
            break;
          }
          setSaveState('saving');
          await api(`/api/entries/${entry.id}`, { content: sending }, 'PUT');
          saved.current = sending;
          if (!pendingSaveRef.current && latest.current === sending) {
            localStorage.removeItem(draftKey);
            setSaveState('saved');
            break;
          }
        }
      } catch {
        setSaveState('error');
      } finally {
        savingRef.current = false;
        inFlightSaveRef.current = null;
      }
    })();
    inFlightSaveRef.current = job;
    return job;
  }, [entry.id, draftKey]);

  useEffect(() => {
    if (!savingRef.current && content === saved.current) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ t: Date.now(), baseUpdatedAt: entry.updated_at, content }));
    } catch {
      // 本地存储不可用时仍然会自动保存到服务器
    }
    if (!savingRef.current) setSaveState('dirty');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => void save(), 1200);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [content, draftKey, entry.updated_at, save]);

  // 断网恢复后自动重试未保存的草稿
  useEffect(() => {
    function onOnline() {
      if (latest.current !== saved.current) void save();
    }
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [save]);

  async function changeDate(value: string) {
    if (!value) return;
    setDate(value);
    try {
      await api(`/api/entries/${entry.id}`, { date: value }, 'PUT');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const showReview = useCallback((next: ReviewView, nextLevel?: LevelInfo) => {
    reviewId.current = next.id;
    setReview(next);
    setError('');
    if (nextLevel) setLevel(nextLevel);
    setActive(null);
    setTab('corrected');
    // 等批改的时候又改过日记，就留在编辑状态
    if (latest.current === next.original_text) {
      saved.current = next.original_text;
      localStorage.removeItem(draftKey);
      setSaveState('saved');
      setPreview(false);
      setEditing(false);
    }
  }, [draftKey]);

  // 批改在服务器上进行。提交后切到别的页面再回来，这个组件是全新的，
  // 所以打开时先问一次进度；还在批改就每隔几秒再问，直到出结果。
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waited = expectReviewRef.current;
    let netFails = 0;
    async function tick() {
      let s: ReviewStatus | null = null;
      try {
        s = await api<ReviewStatus>(`/api/entries/${entry.id}/review`, undefined, 'GET');
        netFails = 0;
      } catch {
        netFails += 1;
      }
      if (stop || submitting.current) return;
      if (!s) {
        if (waited && netFails < 5) {
          timer = setTimeout(tick, 2500);
          return;
        }
        expectReviewRef.current = false;
        setReviewing(false);
        if (waited) setError('网络连接中断，无法获取批改进度，恢复网络后请刷新页面。');
        return;
      }
      if (s.reviewing) {
        waited = true;
        expectReviewRef.current = true;
        setReviewing(true);
        timer = setTimeout(tick, 2500);
        return;
      }
      expectReviewRef.current = false;
      setReviewing(false);
      if (s.review && s.review.id > reviewId.current) showReview(s.review, s.level);
      else if (s.error && (waited || statusCheck === 0)) setError(s.error);
    }
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [entry.id, statusCheck, showReview]);

  async function submitReview() {
    if (submitting.current) return;
    submitting.current = true;
    setError('');
    setReviewing(true);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    try {
      // 等进行中的自动保存结束，防止旧 PUT 晚到覆盖批改内容
      await inFlightSaveRef.current?.catch(() => {});
      const sending = latest.current;
      const out = await api<{ review: ReviewView; level: LevelInfo }>(`/api/entries/${entry.id}/review`, { content: sending });
      expectReviewRef.current = false;
      showReview(out.review, out.level);
      setReviewing(false);
    } catch (e) {
      setError((e as Error).message);
      // 可能是这篇已经在批改了（比如在另一个标签页提交的），按服务器的状态为准
      setStatusCheck((n) => n + 1);
    } finally {
      submitting.current = false;
    }
  }

  async function openManualReview() {
    setError('');
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await inFlightSaveRef.current?.catch(() => {});
    const snapshot = latest.current;
    if (!snapshot.trim()) return;
    setManualText(snapshot);
  }

  async function remove() {
    if (!confirm('确定删除这篇日记吗？批改记录也会一起删除。')) return;
    try {
      await api(`/api/entries/${entry.id}`, undefined, 'DELETE');
      localStorage.removeItem(draftKey);
      router.push('/');
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function addPhrase(p: PhraseSuggestion) {
    try {
      const out = await api<{ vocab: { kind: 'word' | 'phrase' } }>('/api/vocab', {
        term: p.pattern,
        meaning: p.meaning,
        example: p.example,
        source_sentence: p.source,
        source_type: p.reason,
        entry_id: entry.id,
        kind: 'phrase',
      });
      setAdded((prev) => new Map(prev).set(normKey(p.pattern), out.vocab?.kind ?? 'phrase'));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function addVocab(v: VocabSuggestion) {
    try {
      const out = await api<{ vocab: { kind: 'word' | 'phrase' } }>('/api/vocab', {
        term: v.term,
        phonetic: v.phonetic,
        meaning: v.meaning,
        example: v.example,
        source_sentence: v.source,
        source_type: v.reason,
        entry_id: entry.id,
      });
      setAdded((prev) => new Map(prev).set(normKey(v.term), out.vocab?.kind ?? 'word'));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const focusIssue = useCallback((idx: number) => {
    setActive(idx);
    document.getElementById(`issue-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  useEffect(() => {
    function onFocusIssue(e: Event) {
      const id = (e as CustomEvent<string>).detail;
      const m = typeof id === 'string' ? id.match(/^issue-(\d+)$/) : null;
      if (m) focusIssue(Number(m[1]));
    }
    window.addEventListener('diary-focus-issue', onFocusIssue);
    return () => window.removeEventListener('diary-focus-issue', onFocusIssue);
  }, [focusIssue]);

  function toggleSpeak(text: string) {
    if (speakCheckRef.current) {
      clearInterval(speakCheckRef.current);
      speakCheckRef.current = null;
    }
    if (speaking) {
      stopSpeaking();
      setSpeaking(false);
      return;
    }
    if (speak(text)) {
      setSpeaking(true);
      speakCheckRef.current = setInterval(() => {
        if (!isSpeaking()) {
          setSpeaking(false);
          if (speakCheckRef.current) {
            clearInterval(speakCheckRef.current);
            speakCheckRef.current = null;
          }
        }
      }, 500);
    }
  }

  const result = review?.result;
  const parts = useMemo(() => (review ? segment(review.original_text, review.result.issues) : []), [review]);
  const hasReview = !!review;

  // 原文滚出屏幕、而修改说明还在屏幕里时，把原文浮在顶部
  useEffect(() => {
    if (!hasReview) return;
    function update() {
      const orig = origRef.current?.getBoundingClientRect();
      const list = issuesRef.current?.getBoundingClientRect();
      setFloating(!!orig && !!list && orig.bottom < 0 && list.bottom > 200);
    }
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [hasReview]);

  // 浮动原文里，把当前选中的那处滚到看得见的位置
  useEffect(() => {
    const body = floatBody.current;
    if (!floating || !floatOpen || active === null || !body) return;
    const mark = body.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    if (mark) body.scrollTop = mark.offsetTop - body.clientHeight / 2 + mark.offsetHeight / 2;
  }, [active, floating, floatOpen]);

  const originalMarks = result
    ? parts.map((p, i) =>
        p.idx === null ? (
          <span key={i}>{p.text}</span>
        ) : (
          <mark
            key={i}
            data-idx={p.idx}
            data-lookup-issue={`issue-${p.idx}`}
            className={`hl ${result.issues[p.idx].severity} ${active === p.idx ? 'active' : ''}`}
            onClick={(e) => { if (!e.defaultPrevented) focusIssue(p.idx!); }}
            title={result.issues[p.idx].corrected}
          >
            {p.text}
          </mark>
        ),
      )
    : null;
  const phrases = result?.phrases ?? [];
  const stale = !!review && review.original_text !== content;
  const words = countWords(content);
  const levelHint =
    level.mode === 'manual' && level.detected && level.detected !== level.chosen
      ? `你最近几篇的写作接近"${levelLabel(level.detected)}"水平，当前设置是"${levelLabel(level.chosen)}"。`
      : '';
  const rightText = result ? (tab === 'polished' && result.polished_text ? result.polished_text : result.corrected_text) : '';

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Link href="/" className="muted">← 返回</Link>
        <input
          type="date"
          className="date-input"
          value={date}
          onChange={(e) => changeDate(e.target.value)}
          aria-label="日记日期"
        />
        <span className="muted small">{words} 词</span>
        <span className="spacer" />
        <span className="small muted" aria-live="polite">
          {saveState === 'saved' && '已保存'}
          {saveState === 'dirty' && '未保存…'}
          {saveState === 'saving' && '保存中…'}
          {saveState === 'error' && <span style={{ color: 'var(--must)' }}>保存失败，草稿留在本机，联网后会自动重试</span>}
        </span>
        {saveState === 'error' && <button onClick={save}>重试保存</button>}
        <button className="ghost danger" onClick={remove}>删除</button>
      </div>

      {error && <div className="banner error" role="alert">{error}</div>}

      {floating && result && (
        <div className="orig-float">
          <div className="orig-float-inner">
            <div className="row">
              <strong className="small">原文</strong>
              <span className="muted small">点高亮处可以跳到对应的说明</span>
              <span className="spacer" />
              <button className="ghost" onClick={() => setFloatOpen((o) => !o)}>{floatOpen ? '收起' : '展开'}</button>
            </div>
            {floatOpen && <div className="en orig-float-body" ref={floatBody}>{originalMarks}</div>}
          </div>
        </div>
      )}

      {editing && (
        <>
          {!content.trim() && (
            <div className="banner info">
              今日话题：<span className="en" style={{ fontSize: 15 }}>{topic.en}</span>（{topic.zh}）可以写：{topic.hints.join('、')}。
              不会的词直接写中文。
            </div>
          )}
          {preview ? <div className="editor en draft-preview" lang="en">{content}</div> : <textarea
            className="editor"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Today I ... （不会的词直接写中文，比如：I went to the 超市 to buy some 蔬菜.）"
            spellCheck={false}
            autoFocus={!entry.content}
            lang="en"
          />}
          <div className="row" style={{ margin: '12px 0 20px' }}>
            {aiMode === 'manual' ? (
              <button className="primary" onClick={() => void openManualReview()} disabled={reviewing || !content.trim()}>
                {review ? '重新批改' : '提交批改'}
              </button>
            ) : (
              <>
                <button className="primary" onClick={submitReview} disabled={reviewing || !content.trim() || !aiReady}>
                  {reviewing ? (<><span className="spinner" />AI 正在批改…</>) : review ? '重新批改' : '提交批改'}
                </button>
                <button onClick={() => void openManualReview()} disabled={reviewing || !content.trim()}>复制提示词</button>
              </>
            )}
            {review && !stale && <button onClick={() => setEditing(false)}>收起编辑</button>}
            <button onClick={() => setPreview((visible) => !visible)} disabled={!content.trim()}>
              {preview ? '继续编辑' : '预览并查词'}
            </button>
            <span className="muted small">
              {aiMode === 'manual' ? (
                `手动模式：复制提示词给外部 AI，再粘贴回复导入 · 按"${levelLabel(level.effective)}"水平批改${level.mode === 'auto' ? '（自动识别）' : ''}`
              ) : !aiReady ? (
                <>还没有配置 API 密钥，可直接点「复制提示词」或<Link href="/settings">去设置</Link></>
              ) : reviewing ? (
                '通常需要 10–60 秒。日记已经保存，可以先去别的页面，回来还能看到结果。'
              ) : (
                `按"${levelLabel(level.effective)}"水平批改${level.mode === 'auto' ? '（自动识别）' : ''}`
              )}
            </span>
          </div>
        </>
      )}

      {result && review && (
        <>
          {stale && <div className="banner warn">日记在批改后修改过，下面是上一次的批改结果。</div>}
          {levelHint && (
            <div className="banner info">{levelHint}<Link href="/settings">去调整</Link></div>
          )}

          {(result.praise || result.key_points.length > 0) && (
            <div className="card">
              {result.praise && <p><strong>写得好的地方：</strong>{result.praise}</p>}
              {result.key_points.length > 0 && (
                <>
                  <strong>这篇最值得记住的：</strong>
                  <ul className="points">
                    {result.key_points.map((p, i) => <li key={i}>{p}</li>)}
                  </ul>
                </>
              )}
            </div>
          )}

          <div className="compare">
            <div className="pane" ref={origRef}>
              <div className="pane-head">
                <h3>原文</h3>
                <span className="spacer" />
                {!editing && <button onClick={() => setEditing(true)}>修改日记</button>}
              </div>
              <div className="en">{originalMarks}</div>
            </div>
            <div className="pane">
              <div className="pane-head">
                <div className="tabs" role="tablist">
                  <button role="tab" aria-selected={tab === 'corrected'} className={tab === 'corrected' ? 'on' : ''} onClick={() => setTab('corrected')}>修改版</button>
                  {result.polished_text && (
                    <button role="tab" aria-selected={tab === 'polished'} className={tab === 'polished' ? 'on' : ''} onClick={() => setTab('polished')}>润色版</button>
                  )}
                </div>
                <span className="spacer" />
                {!stale && <Link className="btn" href={`/entry/${entry.id}/translate`}>回译练习</Link>}
                <button onClick={() => toggleSpeak(rightText)}>{speaking ? '停止' : '朗读'}</button>
              </div>
              <div className="en">{rightText}</div>
              <p className="muted small" style={{ marginTop: 10, marginBottom: 0 }}>
                {tab === 'corrected' ? '只改了必须改的地方，保留你自己的写法。' : '同样的内容，更自然的写法，可以作为模仿的目标。'}
              </p>
            </div>
          </div>

          <div className="row" style={{ margin: '20px 0 10px' }}>
            <h2 style={{ margin: 0 }}>修改说明（{result.issues.length}）</h2>
            <span className="spacer" />
            <div className="legend">
              <span><i style={{ background: 'var(--must)' }} />必须改</span>
              <span><i style={{ background: 'var(--suggest)' }} />建议改</span>
              <span><i style={{ background: 'var(--advanced)' }} />进阶表达</span>
            </div>
          </div>
          {result.issues.length === 0 && <div className="banner ok">这篇没有需要改的地方，写得很好。</div>}
          <div ref={issuesRef}>
          {result.issues.map((it, idx) => (
            <div
              key={idx}
              id={`issue-${idx}`}
              className={`issue ${it.severity} ${active === idx ? 'active' : ''}`}
              onClick={() => setActive(idx)}
            >
              <div className="row">
                <span className={`badge ${it.severity}`}>{SEVERITY_LABEL[it.severity]}</span>
                <span className="badge">{ISSUE_TYPE_LABEL[it.type]}{it.category && it.category !== ISSUE_TYPE_LABEL[it.type] ? ` · ${it.category}` : ''}</span>
              </div>
              <div className="change">
                <del className="lookup">{it.original}</del> → <ins className="lookup">{it.corrected}</ins>
              </div>
              <p>{it.explanation}</p>
            </div>
          ))}
          </div>

          {result.vocab.length > 0 && (
            <>
              <h2 style={{ margin: '24px 0 10px' }}>值得收进生词本的</h2>
              <div className="vocab-grid">
                {result.vocab.map((v, i) => {
                  const hasKind = added.get(normKey(v.term));
                  return (
                    <div className="vocab-card" key={i}>
                      <div className="row">
                        <span className="term lookup">{v.term}</span>
                        <span className="muted small">{v.phonetic}</span>
                        <span className="spacer" />
                        <button className="ghost" onClick={() => speak(v.term)} aria-label={`朗读 ${v.term}`}>朗读</button>
                      </div>
                      <div>{v.meaning} <span className="badge">{VOCAB_REASON_LABEL[v.reason]}</span></div>
                      {v.example && <div className="ex">{v.example}</div>}
                      <div style={{ marginTop: 8 }}>
                        <button onClick={() => addVocab(v)} disabled={!!hasKind}>
                          {hasKind ? (hasKind === 'phrase' ? '已在搭配本' : '已在生词本') : '加入生词本'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {phrases.length > 0 && (
            <>
              <h2 style={{ margin: '24px 0 10px' }}>值得收进搭配本的</h2>
              <div className="vocab-grid">
                {phrases.map((p, i) => {
                  const hasKind = added.get(normKey(p.pattern));
                  return (
                    <div className="vocab-card" key={i}>
                      <div className="row">
                        <span className="term lookup">{p.pattern}</span>
                        <span className="spacer" />
                        <button className="ghost" onClick={() => speak(speakable(p.pattern))} aria-label={`朗读 ${p.pattern}`}>朗读</button>
                      </div>
                      <div>{p.meaning} <span className="badge">{PHRASE_REASON_LABEL[p.reason]}</span></div>
                      {p.example && <div className="ex">{p.example}</div>}
                      <div style={{ marginTop: 8 }}>
                        <button onClick={() => addPhrase(p)} disabled={!!hasKind}>
                          {hasKind ? (hasKind === 'word' ? '已在生词本' : '已在搭配本') : '加入搭配本'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <p className="muted small" style={{ marginTop: 24 }}>
            批改于 <span suppressHydrationWarning>{new Date(review.created_at).toLocaleString('zh-CN')}</span>
            {review.model ? ` · ${modelDisplayName(review.model)}` : ''}
            {result.level_estimate ? ` · 本篇水平估计：${levelLabel(result.level_estimate)}` : ''}
            。AI 也会出错，有疑问的地方可以多查一下。
          </p>
        </>
      )}

      {manualText !== null && (
        <ManualPromptModal
          title="批改日记 · 复制提示词"
          loadPrompt={async () => {
            const out = await api<{ prompt: string }>(`/api/entries/${entry.id}/review`, { content: manualText, manual: 'prompt' });
            if (latest.current === manualText) {
              saved.current = manualText;
              localStorage.removeItem(draftKey);
              setSaveState('saved');
            }
            return out.prompt;
          }}
          onImport={async (reply) => {
            const out = await api<{ review: ReviewView; level: LevelInfo }>(`/api/entries/${entry.id}/review`, {
              content: manualText,
              manual: 'import',
              reply,
            });
            showReview(out.review, out.level);
          }}
          onClose={() => setManualText(null)}
        />
      )}
    </>
  );
}
