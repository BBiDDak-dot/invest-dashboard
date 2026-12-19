import Link from "next/link";
import { notFound } from "next/navigation";
import { ReportMarkdown } from "@/components/ReportMarkdown";
import { getEvent } from "@/lib/research";
import { ImpactBadge } from "../../Badges";

export default async function EventPage({ params }: PageProps<"/research/e/[id]">) {
  const e = await getEvent(decodeURIComponent((await params).id));
  if (!e) notFound();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-500">
        <Link href="/research" className="hover:underline">
          ← AI 리서치
        </Link>
        <span>
          {e.ticker} · {e.market === "KR" ? "국내" : "미국"} · {e.date}
        </span>
      </div>
      <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="font-medium">{e.name}</span>
          <span className="text-sm text-zinc-500">[{e.kind}]</span>
          <ImpactBadge impact={e.impact} severity={e.severity} />
          {e.action && <span className="text-sm text-zinc-600 dark:text-zinc-400">{e.action}</span>}
        </div>
        {e.headline && <div className="mt-1 text-sm">{e.headline}</div>}
        <div className="mt-1 text-xs text-zinc-500">잡힌 일: {e.trigger}</div>
      </div>
      {e.judgment && (
        <article className="report-md rounded-lg border border-zinc-200 p-6 dark:border-zinc-800">
          <div className="mb-2 text-xs text-zinc-400">투자 판단 (Claude)</div>
          <ReportMarkdown text={e.judgment} />
        </article>
      )}
      {e.research && (
        <article className="report-md rounded-lg border border-zinc-200 p-6 dark:border-zinc-800">
          <div className="mb-2 text-xs text-zinc-400">원인 조사 (Gemini)</div>
          <ReportMarkdown text={e.research} />
          {e.sources.length > 0 && (
            <>
              <h2>자료</h2>
              <ol>
                {e.sources.map((s, i) => (
                  <li key={i}>
                    <a href={s.url} target="_blank" rel="noreferrer">
                      {s.title}
                    </a>
                  </li>
                ))}
              </ol>
            </>
          )}
        </article>
      )}
      <div className="text-xs text-zinc-400">
        {e.models} · {e.created_at.slice(0, 16).replace("T", " ")} UTC{e.cost_usd ? ` · Claude $${Number(e.cost_usd).toFixed(3)}` : ""} · AI가 쓴 글이라 원문 확인 후 판단할 것
      </div>
    </>
  );
}
