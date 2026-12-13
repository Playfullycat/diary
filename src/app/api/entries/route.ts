import { NextResponse } from 'next/server';
import { guard } from '@/lib/auth';
import { get, localDate, nowIso, run } from '@/lib/db';
import { isValidIsoDate } from '@/lib/shared';

export async function POST(req: Request) {
  const denied = await guard(req);
  if (denied) return denied;
  const raw = await req.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const asked = typeof body.date === 'string' ? body.date : '';
  const date = isValidIsoDate(asked) ? asked : localDate();

  // 当天已有空白日记就直接用它，避免点多次产生一堆空记录
  const empty = get<{ id: number }>(
    "SELECT id FROM entries WHERE date = ? AND trim(content, ' ' || char(9, 10, 13)) = '' LIMIT 1",
    date,
  );
  if (empty) return NextResponse.json({ id: empty.id });

  const now = nowIso();
  const info = run('INSERT INTO entries(date, content, created_at, updated_at) VALUES(?, ?, ?, ?)', date, '', now, now);
  return NextResponse.json({ id: Number(info.lastInsertRowid) });
}
