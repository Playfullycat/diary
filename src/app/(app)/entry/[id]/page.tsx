import { notFound } from 'next/navigation';
import { all, get, type Entry } from '@/lib/db';
import { levelInfo } from '@/lib/level';
import { isReviewing, latestReview } from '@/lib/review-state';
import { aiAvailability } from '@/lib/settings';
import { topicFor } from '@/lib/topics';
import EntryEditor from './EntryEditor';

export default async function EntryPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const entry = Number.isInteger(id) ? get<Entry>('SELECT * FROM entries WHERE id = ?', id) : undefined;
  if (!entry) notFound();

  const ai = aiAvailability();

  return (
    <EntryEditor
      entry={entry}
      initialReview={latestReview(id)}
      initialReviewing={isReviewing(id)}
      initialLevel={levelInfo()}
      vocabItems={all<{ term_key: string; kind: 'word' | 'phrase' }>('SELECT term_key, kind FROM vocab')}
      aiMode={ai.mode}
      aiReady={ai.apiReady}
      topic={topicFor(entry.date)}
    />
  );
}
