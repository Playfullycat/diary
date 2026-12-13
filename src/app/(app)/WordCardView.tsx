'use client';

import { speak, speakable } from '@/lib/client';
import { plain, splitStars, type WordCard } from '@/lib/word-card';

function Stars({ text }: { text: string }) {
  return (
    <>
      {splitStars(text).map((p, i) => (p.hit ? <b key={i} className="wc-hit">{p.text}</b> : <span key={i}>{p.text}</span>))}
    </>
  );
}

function Say({ text, label }: { text: string; label: string }) {
  return (
    <button type="button" className="wc-say" onClick={() => speak(speakable(plain(text)))} aria-label={`朗读 ${label}`} title="朗读">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
        <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
        <path d="M16 8.5a4.5 4.5 0 0 1 0 7M18.5 6a8 8 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/** 单词图解：仿词典的图解卡片，插图用 emoji */
export default function WordCardView({ card }: { card: WordCard }) {
  return (
    <div className="wc">
      <div className="wc-head">
        <div>
          <div className="wc-word">
            {card.headword} <Say text={card.headword} label={card.headword} />
          </div>
          <div className="wc-ipa">
            {card.uk && <span>英 /{card.uk}/</span>}
            {card.us && <span>美 /{card.us}/</span>}
          </div>
          {card.form_note && <div className="muted small">{card.form_note}</div>}
        </div>
        <dl className="wc-facts">
          {card.pos.length > 0 && (<><dt>词性</dt><dd>{card.pos.join('、')}</dd></>)}
          <dt>中文释义</dt><dd>{card.meaning}</dd>
          {card.synonyms.length > 0 && (<><dt>近义词</dt><dd className="en-inline">{card.synonyms.join(', ')}</dd></>)}
        </dl>
      </div>

      <section className="wc-sec wc-green">
        <h3><span className="wc-num">1</span>基本用法</h3>
        <div className="wc-basic">
          <p>{card.basic || card.meaning}</p>
          {card.emoji && <div className="wc-hero" aria-hidden="true">{card.emoji}</div>}
        </div>
      </section>

      <section className="wc-sec wc-blue">
        <h3><span className="wc-num">2</span>用法与例句</h3>
        <div className="wc-examples">
          {card.examples.map((e, i) => (
            <div className="wc-ex" key={i}>
              {e.emoji && <div className="wc-ex-pic" aria-hidden="true">{e.emoji}</div>}
              <div className="wc-ex-en"><Stars text={e.en} /> <Say text={e.en} label="例句" /></div>
              <div className="wc-ex-zh">{e.zh}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="wc-pair">
        {card.collocations.length > 0 && (
          <section className="wc-sec wc-purple">
            <h3><span className="wc-num">3</span>常用搭配</h3>
            <table className="wc-table">
              <tbody>
                {card.collocations.map((c, i) => (
                  <tr key={i}><td className="en-inline">{c.en}</td><td>{c.zh}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {card.compare.length > 0 && (
          <section className="wc-sec wc-yellow">
            <h3><span className="wc-num">4</span>近义词对比</h3>
            {card.compare.map((c, i) => (
              <p key={i}><strong className="en-inline">{c.word}</strong>：{c.zh}</p>
            ))}
          </section>
        )}
      </div>

      {card.tips.length > 0 && (
        <section className="wc-sec wc-blue">
          <h3><span className="wc-num">5</span>小贴士</h3>
          <ol className="wc-tips">
            {card.tips.map((t, i) => <li key={i}>{t}</li>)}
          </ol>
        </section>
      )}
    </div>
  );
}
