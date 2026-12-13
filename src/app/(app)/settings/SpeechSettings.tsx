'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/client';
import { englishVoices, previewSpeech, resetAutomaticVoice, saveTtsPrefs, systemVoiceId, ttsPrefs, voiceScore, type TtsPrefs } from '@/lib/speech';

const SAMPLE = 'Please put the vegetables on a plate. I went to the park with my friends yesterday.';

interface Props {
  initial: Record<string, string | boolean>;
  aiProtocol?: string;
}

type Msg = { kind: 'ok' | 'error'; text: string } | null;

export default function SpeechSettings({ initial, aiProtocol }: Props) {
  const str = (k: string, src = initial) => String(src[k] ?? '');
  const [mounted, setMounted] = useState(false);
  const [prefs, setPrefs] = useState<TtsPrefs>({ engine: 'browser', voice: '', rate: 0.9 });
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [ai, setAi] = useState({ tts_model: str('tts_model') || 'gpt-4o-mini-tts', tts_voice: str('tts_voice') || 'alloy', tts_base_url: str('tts_base_url'), tts_api_key: '' });
  const [hasKey, setHasKey] = useState(!!initial.has_tts_api_key);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState('');
  const sharesAi = (aiProtocol ?? str('ai_protocol')) === 'openai';

  useEffect(() => {
    setAi({
      tts_model: str('tts_model', initial) || 'gpt-4o-mini-tts',
      tts_voice: str('tts_voice', initial) || 'alloy',
      tts_base_url: str('tts_base_url', initial),
      tts_api_key: '',
    });
    setHasKey(!!initial.has_tts_api_key);
  }, [initial]);

  useEffect(() => {
    setMounted(true);
    setPrefs(ttsPrefs());
    const load = () => setVoices(englishVoices());
    load();
    // Chrome 的语音列表是异步加载的
    window.speechSynthesis?.addEventListener('voiceschanged', load);
    return () => window.speechSynthesis?.removeEventListener('voiceschanged', load);
  }, []);

  function update(p: Partial<TtsPrefs>) {
    const next = { ...prefs, ...p };
    setPrefs(next);
    saveTtsPrefs(next);
  }

  const selectedId = mounted ? systemVoiceId(prefs) : '';
  const selected = selectedId ? voices.find((v) => v.voiceURI === selectedId) : voices.find((v) => voiceScore(v) >= 0);
  const label = (v: SpeechSynthesisVoice) =>
    `${v.name}（${v.lang}${v.localService ? '' : '，在线'}）${voiceScore(v) >= 40 ? ' ★ 高质量' : ''}${voiceScore(v) < 0 ? ' — 搞怪语音，别选' : ''}`;

  async function testSpeech(engine: TtsPrefs['engine']) {
    setBusy(engine);
    setMsg(null);
    try {
      const played = await previewSpeech(SAMPLE, { ...prefs, engine }, engine === 'ai' ? ai : undefined);
      if (played) setMsg({ kind: 'ok', text: engine === 'ai' ? 'AI 语音试听完成。保存设置并选择 AI 语音即可使用。' : '系统语音试听完成。' });
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    } finally {
      if (engine === 'browser') setVoices(englishVoices());
      setBusy('');
    }
  }

  async function saveAi() {
    setBusy('save');
    setMsg(null);
    try {
      const out = await api<{ settings: Record<string, string | boolean> }>('/api/settings', { action: 'save', values: ai });
      setHasKey(!!out.settings.has_tts_api_key);
      setAi((a) => ({ ...a, tts_api_key: '' }));
      setMsg({ kind: 'ok', text: 'AI 语音设置已保存。' });
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="card" id="speech">
      <h2>发音</h2>
      <p className="muted small">发音方式和系统语音只保存在这台设备上，手机和电脑可以分别设置。</p>
      <div className="grid2">
        <label className="field"><span>发音方式</span>
          <select value={prefs.engine} onChange={(e) => update({ engine: e.target.value as TtsPrefs['engine'] })}>
            <option value="browser">系统语音（免费）</option>
            <option value="ai">AI 语音（更自然，按字数收费）</option>
          </select>
        </label>
        <label className="field"><span>语速 {prefs.rate.toFixed(2)}</span>
          <input type="range" min={0.6} max={1.2} step={0.05} value={prefs.rate} onChange={(e) => update({ rate: Number(e.target.value) })} />
        </label>
      </div>

      <label className="field"><span>系统语音</span>
        <select className="voice-list" value={prefs.voice} onChange={(e) => {
          const voice = e.target.value;
          if (!voice) resetAutomaticVoice();
          update({ voice });
        }}>
          <option value="">自动选定{selected && !prefs.voice ? `（${selected.name}）` : ''}</option>
          {prefs.voice && !selected && <option value={prefs.voice}>先前选定的声音（当前不可用）</option>}
          {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{label(v)}</option>)}
        </select>
      </label>
      {selectedId && !selected && <p className="muted small">选定的英语语音当前不可用，可以重新选择一个声音。</p>}
      <div className="row">
        <button onClick={() => void testSpeech('browser')} disabled={!!busy}>{busy === 'browser' ? '试听中…' : '试听系统语音'}</button>
        {!prefs.voice && selectedId && <button onClick={() => { resetAutomaticVoice(); setVoices(englishVoices()); }} disabled={!!busy}>重新自动选定</button>}
      </div>
      <p className="muted small">
        想要免费又自然的声音：电脑上用 Edge 浏览器打开本站，选带"Natural"的语音（如 Microsoft Ava / Andrew Online (Natural)）；
        iPhone 在"设置 → 辅助功能 → 朗读内容 → 声音 → 英语"里下载"增强"或"优化"音质的声音，再回来选它。
      </p>

      <h3 style={{ marginTop: 18 }}>AI 语音</h3>
      <p className="muted small">
        调用 OpenAI 兼容的语音接口（/audio/speech）。{sharesAi ? '不填地址和密钥时，沿用上面 AI 模型的设置；中转站不一定支持语音，先点"试听"确认。' : '你的 AI 模型不是 OpenAI 兼容协议，需要在这里单独填写地址和密钥。'}
        念过的句子会存在服务器上，同一句话只收一次费。
      </p>
      <div className="grid2">
        <label className="field"><span>语音模型</span>
          <input type="text" value={ai.tts_model} onChange={(e) => setAi({ ...ai, tts_model: e.target.value })} placeholder="gpt-4o-mini-tts" />
        </label>
        <label className="field"><span>声音</span>
          <input type="text" value={ai.tts_voice} onChange={(e) => setAi({ ...ai, tts_voice: e.target.value })} placeholder="alloy、nova、coral、sage…" />
        </label>
        <label className="field"><span>接口地址（可不填）</span>
          <input type="text" value={ai.tts_base_url} onChange={(e) => setAi({ ...ai, tts_base_url: e.target.value })} placeholder={sharesAi ? '沿用 AI 模型的地址' : 'https://api.openai.com/v1'} />
        </label>
        <label className="field"><span>密钥{hasKey ? '（已保存，留空不修改）' : '（可不填）'}</span>
          <input type="password" value={ai.tts_api_key} onChange={(e) => setAi({ ...ai, tts_api_key: e.target.value })} autoComplete="off" placeholder={hasKey ? '••••••••' : sharesAi ? '沿用 AI 模型的密钥' : ''} />
        </label>
      </div>
      <div className="row">
        <button className="primary" onClick={saveAi} disabled={!!busy}>保存</button>
        <button onClick={() => void testSpeech('ai')} disabled={!!busy}>{busy === 'ai' ? '试听中…' : '试听 AI 语音'}</button>
      </div>
      {msg && <div className={`banner ${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'} style={{ marginTop: 12, marginBottom: 0 }}>{msg.text}</div>}
    </section>
  );
}
