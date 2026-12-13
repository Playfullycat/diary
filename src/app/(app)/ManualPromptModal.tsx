'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export interface ManualPromptModalProps {
  title: string;
  initialPrompt?: string;
  loadPrompt?: () => Promise<string | null>;
  onImport: (reply: string) => Promise<void>;
  onClose: () => void;
}

type Phase = 'loading' | 'ready' | 'importing';

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Plain HTTP LAN deployments may lack clipboard permissions; fall back below.
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export default function ManualPromptModal({ title, initialPrompt, loadPrompt, onImport, onClose }: ManualPromptModalProps) {
  const [phase, setPhase] = useState<Phase>(initialPrompt !== undefined ? 'ready' : 'loading');
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [reply, setReply] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const loadRef = useRef(loadPrompt);
  loadRef.current = loadPrompt;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const fetchPrompt = useCallback(async () => {
    if (!loadRef.current) return;
    setPhase('loading');
    setError('');
    try {
      const next = await loadRef.current();
      if (next === null) {
        closeRef.current();
        return;
      }
      if (!next) {
        setError('没有生成出可用的提示词，请重试。');
        setPhase('ready');
        return;
      }
      setPrompt(next);
      setPhase('ready');
    } catch (e) {
      setError((e as Error).message);
      setPhase('ready');
    }
  }, []);

  useEffect(() => {
    if (initialPrompt !== undefined) return;
    let cancelled = false;
    (async () => {
      if (!loadRef.current) {
        if (!cancelled) setPhase('ready');
        return;
      }
      try {
        const next = await loadRef.current();
        if (cancelled) return;
        if (next === null) {
          closeRef.current();
          return;
        }
        if (!next) {
          setError('没有生成出可用的提示词，请重试。');
          setPhase('ready');
          return;
        }
        setPrompt(next);
        setPhase('ready');
      } catch (e) {
        if (!cancelled) {
          setError((e as Error).message);
          setPhase('ready');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [initialPrompt]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      if (phase !== 'importing') closeRef.current();
    }
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [phase]);

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  async function handleCopy() {
    if (!prompt) return;
    const ok = await copyText(prompt);
    if (ok) {
      setCopied(true);
      setError('');
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } else {
      promptRef.current?.focus();
      promptRef.current?.select();
      setError('浏览器限制了自动复制，已全选提示词，按 Ctrl+C / ⌘C 复制即可。');
    }
  }

  async function handleImport() {
    if (!reply.trim()) {
      setError('请先粘贴 AI 返回的内容。');
      return;
    }
    setError('');
    setPhase('importing');
    try {
      await onImport(reply);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setPhase('ready');
    }
  }

  const busy = phase === 'importing';

  return (
    <div className="wc-overlay mp-overlay" onClick={() => { if (!busy) onClose(); }}>
      <div className="mp-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 4 }}>
          <h2 style={{ margin: 0 }}>{title}</h2>
          <span className="spacer" />
          <button className="ghost" onClick={onClose} disabled={busy} aria-label="关闭">✕</button>
        </div>

        <div className="mp-steps">
          <span><b>1</b>复制下方提示词</span>
          <span><b>2</b>发给任意 AI 或 Agent</span>
          <span><b>3</b>把完整回复粘贴到下面并导入</span>
        </div>

        {phase === 'loading' ? (
          <p className="muted" role="status" style={{ padding: '20px 0' }}><span className="spinner" />正在生成提示词…</p>
        ) : (
          <>
            {prompt && (
              <>
                <div className="mp-sec">
                  <div className="row mp-sec-head">
                    <span className="small muted">提示词（{prompt.length} 字）</span>
                    <span className="spacer" />
                    <button className={copied ? 'primary' : ''} onClick={() => void handleCopy()}>
                      {copied ? '已复制' : '复制提示词'}
                    </button>
                  </div>
                  <textarea
                    ref={promptRef}
                    className="mp-prompt"
                    readOnly
                    value={prompt}
                    onFocus={(e) => e.currentTarget.select()}
                    aria-label="提示词内容"
                  />
                </div>

                <div className="mp-sec">
                  <div className="row mp-sec-head">
                    <span className="small muted">粘贴 AI 回复（支持带代码块或思考过程的完整回复）</span>
                    <span className="spacer" />
                    <button className="ghost" onClick={() => { setReply(''); setError(''); }} disabled={!reply || busy}>清空</button>
                  </div>
                  <textarea
                    className="mp-reply"
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    placeholder="把 AI 或 Agent 返回的内容完整粘贴到这里…"
                    disabled={busy}
                    aria-label="AI 回复内容"
                  />
                </div>
              </>
            )}

            {error && <div className="banner error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}

            <div className="row">
              {!prompt && loadPrompt ? (
                <button className="primary" onClick={() => void fetchPrompt()}>重试生成提示词</button>
              ) : (
                <button className="primary" onClick={() => void handleImport()} disabled={!prompt || !reply.trim() || busy}>
                  {busy ? (<><span className="spinner" />正在解析导入…</>) : '解析并导入'}
                </button>
              )}
              <button onClick={onClose} disabled={busy}>取消</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
