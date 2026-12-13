import { NextResponse } from 'next/server';
import { AiError, formatPromptForAgent, parseManualReply } from '@/lib/ai';
import { aiTask } from '@/lib/ai-route';
import { guard } from '@/lib/auth';
import { isBusy } from '@/lib/busy';
import { nowIso, run } from '@/lib/db';
import { levelInfo } from '@/lib/level';
import { addDays, weekStart } from '@/lib/practice';
import { isValidIsoDate } from '@/lib/shared';
import { makeWeekReport, makeWeekReportSpec } from '@/lib/tutor';
import { getReport, loadProgress, reportKey, weekExamples, weekStats } from '@/lib/weekly';

/** 生成（或重新生成）某一周的 AI 小结 */
export async function POST(req: Request) {
  const denied = await guard(req);
  if (denied) return denied;
  const raw = await req.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const asked = typeof body.week === 'string' ? body.week : '';
  if (!isValidIsoDate(asked)) return NextResponse.json({ error: '周的格式不对' }, { status: 400 });
  const week = weekStart(asked);
  const data = loadProgress();
  const stats = weekStats(data, week);
  if (!stats.entries) return NextResponse.json({ error: '这一周没有日记，没什么可总结的。' }, { status: 400 });

  const manual = body.manual === 'prompt' || body.manual === 'import' ? body.manual : null;
  if (manual) {
    const spec = makeWeekReportSpec(stats, weekStats(data, addDays(week, -7)), weekExamples(data, week), levelInfo().effective);
    if (manual === 'prompt') return NextResponse.json({ prompt: formatPromptForAgent(spec) });
    if (isBusy(reportKey(week))) return NextResponse.json({ error: '正在生成中，请稍等。' }, { status: 409 });
    try {
      const { value, model } = parseManualReply(spec, String(body.reply ?? ''));
      run(
        `INSERT INTO reports(week_start, content, model, created_at) VALUES(?,?,?,?)
         ON CONFLICT(week_start) DO UPDATE SET content = excluded.content, model = excluded.model, created_at = excluded.created_at`,
        week, JSON.stringify(value), model, nowIso(),
      );
      return NextResponse.json({ report: getReport(week) });
    } catch (e) {
      if (e instanceof AiError) return NextResponse.json({ error: e.message }, { status: 400 });
      return NextResponse.json({ error: `导入失败：${(e as Error).message}` }, { status: 500 });
    }
  }

  return aiTask(reportKey(week), async () => {
    const { value, model } = await makeWeekReport(stats, weekStats(data, addDays(week, -7)), weekExamples(data, week), levelInfo().effective);
    run(
      `INSERT INTO reports(week_start, content, model, created_at) VALUES(?,?,?,?)
       ON CONFLICT(week_start) DO UPDATE SET content = excluded.content, model = excluded.model, created_at = excluded.created_at`,
      week, JSON.stringify(value), model, nowIso(),
    );
    return { report: getReport(week) };
  });
}
