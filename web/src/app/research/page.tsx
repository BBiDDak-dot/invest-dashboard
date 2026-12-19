import Link from "next/link";
import { Card, Empty } from "@/components/Card";
import { ReportMarkdown } from "@/components/ReportMarkdown";
import { SetupNotice } from "@/components/SetupNotice";
import { getEvents, getScan } from "@/lib/research";
import { ImpactBadge, VerdictBadge } from "./Badges";

const market = (m: string) => (m === "KR" ? "국내" : "미국");

export default async function ResearchPage({ searchParams }: PageProps<"/research">) {
  const week = (await searchParams).week;
  const [{ run, rows, weeks, missing }, events] = await Promise.all([getScan(typeof week === "string" ? week : undefined), getEvents()]);
  const top = rows.filter((r) => r.rank).sort((a, b) => a.rank! - b.rank!);
  const others = rows.filter((r) => !r.rank).slice(0, 60);

  return (
    <>
      <SetupNotice />
      {missing && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          AI 리서치 테이블이 아직 없음. Supabase SQL Editor에서 026_ai_research.sql을 한 번 실행해야 함.
        </div>
      )}

      <Card title="주간 종목 전수 스캔">
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
          {run ? (
            <span>
              {run.week_start} 주 · {run.ran_at.slice(0, 10)} 실행 · 대상 {run.universe?.toLocaleString()}종목 중 {run.scored?.toLocaleString()}종목 판독 · {run.models}
              {run.cost_usd ? ` · Claude $${Number(run.cost_usd).toFixed(2)}` : ""}
            </span>
          ) : (
            <span>아직 실행 기록 없음. 매주 토요일 07시(KST)에 돎(Actions → weekly-scan에서 수동 실행 가능).</span>
          )}
          {weeks.length > 1 && (
            <span className="ml-auto flex gap-2">
              {weeks.map((w) => (
                <Link key={w} href={`/research?week=${w}`} className={w === run?.week_start ? "font-medium text-zinc-900 dark:text-zinc-100" : "hover:underline"}>
                  {w.slice(5)}
                </Link>
              ))}
            </span>
          )}
        </div>
        <p className="mb-3 text-xs text-zinc-500">
          코스피·코스닥·미국 상장사(관심종목 제외)의 최근 실적·공시·수급을 무료 Gemini가 전부 읽고 내 전략(최근 주간 노트·관심종목)에 맞는지 채점 → 상위 30종목을 Claude가 웹 검색으로 확인해 20개를 고름.
        </p>
        {top.length === 0 ? (
          <Empty>결과 없음.</Empty>
        ) : (
          <ol className="divide-y divide-zinc-100 text-sm dark:divide-zinc-900">
            {top.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2">
                <span className="w-6 shrink-0 text-right tabular-nums text-zinc-400">{r.rank}</span>
                <span className="font-medium">{r.name}</span>
                <span className="text-xs text-zinc-500">
                  {r.ticker} · {market(r.market)}
                </span>
                <VerdictBadge verdict={r.verdict} />
                <span className="ml-auto shrink-0 text-xs tabular-nums text-zinc-500">
                  {r.claude_score != null ? `Claude ${r.claude_score}` : ""} · Gemini {r.gemini_score}
                </span>
                <div className="w-full pl-8 text-xs text-zinc-600 dark:text-zinc-400">{r.line ?? r.gemini_reason}</div>
              </li>
            ))}
          </ol>
        )}
        {run?.report && (
          <details className="mt-4 rounded border border-zinc-200 p-3 dark:border-zinc-800" open>
            <summary className="cursor-pointer text-sm font-medium">Claude 보고서</summary>
            <article className="report-md mt-2">
              <ReportMarkdown text={run.report} />
            </article>
          </details>
        )}
        {others.length > 0 && (
          <details className="mt-3 rounded border border-zinc-200 p-3 dark:border-zinc-800">
            <summary className="cursor-pointer text-sm font-medium">Gemini 1차 점수 상위 (최종 20 밖)</summary>
            <ul className="mt-2 space-y-1 text-xs">
              {others.map((r) => (
                <li key={r.id} title={r.facts ?? ""}>
                  <span className="mr-1 tabular-nums text-zinc-400">{r.gemini_score}</span>
                  <span className="font-medium">{r.name}</span> <span className="text-zinc-500">({r.ticker} · {market(r.market)})</span> {r.gemini_reason}
                  {r.finalist ? <span className="ml-1 text-zinc-400">· Claude 검토</span> : null}
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      <Card title="이벤트 딥다이브">
        <p className="mb-3 text-xs text-zinc-500">
          보유·관심종목(+스캔 상위 국내 종목)에 실적 발표·큰 공시·급등락(국내 ±7%, 미국 ±8%)이 생기면 Gemini가 공시 원문·기사로 원인을 조사하고 Claude가 내 투자 논리에 주는 영향을 판단함. 텔레그램으로도 알림.
        </p>
        {events.length === 0 ? (
          <Empty>아직 잡힌 이벤트 없음.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-900">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2">
                <span className="shrink-0 tabular-nums text-xs text-zinc-400">{e.date.slice(5)}</span>
                <Link href={`/research/e/${encodeURIComponent(e.id)}`} className="font-medium hover:underline">
                  {e.name}
                </Link>
                <span className="text-xs text-zinc-500">[{e.kind}]</span>
                <ImpactBadge impact={e.impact} severity={e.severity} />
                {e.action && <span className="text-xs text-zinc-500">{e.action}</span>}
                <div className="w-full pl-10 text-xs text-zinc-600 dark:text-zinc-400">{e.headline ?? e.trigger}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
