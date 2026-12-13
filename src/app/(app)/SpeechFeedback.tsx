'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { englishVoices, SPEECH_STATUS_EVENT } from '@/lib/speech';

export default function SpeechFeedback() {
  const [error, setError] = useState('');
  useEffect(() => {
    englishVoices();
    function update(event: Event) {
      setError((event as CustomEvent<string>).detail);
    }
    window.addEventListener(SPEECH_STATUS_EVENT, update);
    return () => window.removeEventListener(SPEECH_STATUS_EVENT, update);
  }, []);

  if (!error) return null;
  return (
    <aside className="banner error speech-feedback row" role="alert">
      <span>{error}</span>
      <Link href="/settings#speech" onClick={() => setError('')}>发音设置</Link>
      <button className="ghost" onClick={() => setError('')} aria-label="关闭发音提示">✕</button>
    </aside>
  );
}
