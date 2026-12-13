import { NextResponse } from 'next/server';
import { guard } from '@/lib/auth';
import { get, run, type Vocab } from '@/lib/db';

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req);
  if (denied) return denied;
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: '无效的编号' }, { status: 400 });
  if (!get('SELECT id FROM vocab WHERE id = ?', id)) return NextResponse.json({ error: '这个词已经不在了' }, { status: 404 });
  const raw = await req.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  for (const field of ['phonetic', 'meaning', 'example', 'note'] as const) {
    if (typeof body[field] === 'string') run(`UPDATE vocab SET ${field} = ? WHERE id = ?`, (body[field] as string).trim(), id);
  }
  // 在生词本和搭配本之间移动
  if (body.kind === 'word' || body.kind === 'phrase') run('UPDATE vocab SET kind = ? WHERE id = ?', body.kind, id);
  const updated = get<Vocab>('SELECT * FROM vocab WHERE id = ?', id);
  if (!updated) return NextResponse.json({ error: '这个词已经不在了' }, { status: 404 });
  return NextResponse.json({ vocab: updated });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req);
  if (denied) return denied;
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: '无效的编号' }, { status: 400 });
  run('DELETE FROM vocab WHERE id = ?', id);
  return NextResponse.json({ ok: true });
}
