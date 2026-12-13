import { NextResponse } from 'next/server';
import { guard } from '@/lib/auth';
import { get, nowIso, run } from '@/lib/db';
import { clearReviewState } from '@/lib/review-state';
import { isValidIsoDate } from '@/lib/shared';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req);
  if (denied) return denied;
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: '无效的日记编号' }, { status: 400 });
  const raw = await req.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (!get('SELECT id FROM entries WHERE id = ?', id)) return NextResponse.json({ error: '日记不存在' }, { status: 404 });

  if (body.date !== undefined) {
    if (typeof body.date !== 'string' || !isValidIsoDate(body.date)) {
      return NextResponse.json({ error: '日期格式不对' }, { status: 400 });
    }
    run('UPDATE entries SET date = ?, updated_at = ? WHERE id = ?', body.date, nowIso(), id);
  }
  if (typeof body.content === 'string') {
    run('UPDATE entries SET content = ?, updated_at = ? WHERE id = ?', body.content, nowIso(), id);
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req);
  if (denied) return denied;
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: '无效的日记编号' }, { status: 400 });
  run('DELETE FROM entries WHERE id = ?', id);
  clearReviewState(id);
  return NextResponse.json({ ok: true });
}
