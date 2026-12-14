import Link from "next/link";
import { Card, Empty } from "@/components/Card";
import { SetupNotice } from "@/components/SetupNotice";
import type { CallNote } from "@/lib/db";
import { getCallNotes } from "@/lib/queries";

export const metadata = { title: "컨콜 후기 · 삐딱인베스팅" };

const REGIONS = ["국내", "해외"] as const;
// 시즌 = 글 쓴 달 기준 (10~12월 → 3Q, 1~3월 → 전년 4Q·주총)
const SEASON_MONTHS = { 1: "4~6월", 2: "7~9월", 3: "10~12월", 4: "이듬해 1~3월, 주총 포함" } as const;
const seasonLabel = (s: string) => `'${s.slice(2, 4)}.${s.slice(5)}`;

const chip = (on: boolean) =>
  `rounded-md px-2.5 py-1 ${on ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-900"}`;
const badge = "rounded px-1.5 py-0.5 text-[11px]";

function href(p: { season: string; region?: string; kw?: string }) {
  const q = new URLSearchParams({ season: p.season });
  if (p.region) q.set("region", p.region);
  if (p.kw) q.set("kw", p.kw);
  return `/calls?${q}`;
}

// 기술 키워드: 대소문자·띄어쓰기만 다른 건 하나로
const kwKey = (t: string) => t.toLowerCase().replace(/\s+/g, "");

function topKeywords(notes: CallNote[], n: number) {
  const m = new Map<string, { label: string; count: number }>();
  for (const c of notes)
    for (const t of new Set(c.tech ?? [])) {
      const k = kwKey(t);
      const cur = m.get(k);
      m.set(k, { label: cur?.label ?? t, count: (cur?.count ?? 0) + 1 });
    }
  return [...m.values()].filter((x) => x.count >= 2).sort((a, b) => b.count - a.count).slice(0, n);
}

const kstDate = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 9 * 3600_000).toISOString().slice(5, 10).replace("-", "/") : "");

function NoteItem({ c }: { c: CallNote }) {
  return (
    <li className="py-3">
      <div className="mb-1 flex flex-wrap items-center gap-1">
        <span className={`${badge} bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900`}>{c.kind}</span>
        <span className={`${badge} border border-zinc-200 text-zinc-500 dark:border-zinc-700`}>{c.source === "네이버 블로그" ? "블로그" : c.source === "뉴스" ? "기사" : "전사·영문"}</span>
        {c.score === 3 && <span className={`${badge} text-amber-600`}>발언 많음</span>}
      </div>
      <a href={c.url} target="_blank" rel="noreferrer" className="font-medium leading-snug hover:underline">
        {c.title_ko || c.title}
      </a>
      <div className="mt-0.5 text-xs text-zinc-400">
        {c.blog} · {kstDate(c.published_at)}
      </div>
      {c.points && c.points.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-sm text-zinc-700 dark:text-zinc-300">
          {c.points.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      {c.tech && c.tech.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {c.tech.map((t) => (
            <span key={t} className={`${badge} bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300`}>
              {t}
            </span>
          ))}
        </div>
      )}
    </li>
  );
}

export default async function CallsPage({ searchParams }: PageProps<"/calls">) {
  const sp = await searchParams;
  const all = await getCallNotes();
  if (all === null)
    return (
      <div className="space-y-4">
        <h1 className="text-lg font-semibold">컨콜 후기</h1>
        <Empty>call_notes 표가 아직 없음. Supabase SQL Editor에서 023_call_notes.sql을 실행해야 함.</Empty>
      </div>
    );

  const seasons = [...new Set(all.map((c) => c.season).filter((s): s is string => !!s))].sort().reverse();
  const season = typeof sp.season === "string" && seasons.includes(sp.season) ? sp.season : seasons[0] ?? "";
  const region = REGIONS.find((r) => r === sp.region);
  const kw = typeof sp.kw === "string" ? sp.kw : "";

  const inSeason = all.filter((c) => c.season === season && (!region || c.region === region));
  const keywords = topKeywords(inSeason, 24);
  const shown = kw ? inSeason.filter((c) => (c.tech ?? []).some((t) => kwKey(t) === kwKey(kw))) : inSeason;

  // 회사별로 묶고 글 많은 회사부터. 회사 안에서는 회사 발언 많은 글(3점) 먼저
  const byCompany = new Map<string, CallNote[]>();
  for (const c of shown) byCompany.set(c.company ?? "기타", [...(byCompany.get(c.company ?? "기타") ?? []), c]);
  const companies = [...byCompany.entries()]
    .map(([name, list]) => [name, list.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))] as const)
    .sort((a, b) => b[1].length - a[1].length);

  return (
    <div className="space-y-4">
      <SetupNotice />
      <div>
        <h1 className="text-lg font-semibold">컨콜 후기</h1>
        <p className="text-sm text-zinc-500">
          반도체·소부장 기업이 실적 컨퍼런스콜·주총·IR에서 직접 한 말만 모음. 해외는 컨콜 전사(Motley Fool), 국내는 발언을 옮긴 기사와 참석·Q&A 후기 블로그. 봇·짜깁기·필자 해석 위주 글은 Gemini가 거름.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <div className="flex flex-wrap gap-1">
          {seasons.map((s) => (
            <Link key={s} href={href({ season: s, region })} className={chip(s === season)}>
              {seasonLabel(s)} <span className="opacity-60">{all.filter((c) => c.season === s).length}</span>
            </Link>
          ))}
        </div>
        <div className="flex gap-1">
          <Link href={href({ season })} className={chip(!region)}>
            전체
          </Link>
          {REGIONS.map((r) => (
            <Link key={r} href={href({ season, region: r })} className={chip(region === r)}>
              {r}
            </Link>
          ))}
        </div>
        {season && <span className="text-xs text-zinc-400">{SEASON_MONTHS[Number(season.slice(5, 6)) as 1 | 2 | 3 | 4]}에 쓴 글</span>}
      </div>

      {keywords.length > 0 && (
        <Card title="이번 시즌 기술 키워드 (언급한 글 수)">
          <div className="flex flex-wrap gap-1.5 text-sm">
            {kw && (
              <Link href={href({ season, region })} className={chip(false)}>
                전체 보기 ✕
              </Link>
            )}
            {keywords.map((k) => (
              <Link key={k.label} href={href({ season, region, kw: kwKey(k.label) === kwKey(kw) ? "" : k.label })} className={chip(kwKey(k.label) === kwKey(kw))}>
                {k.label} <span className="opacity-60">{k.count}</span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {companies.length === 0 ? (
        <Empty>{all.length === 0 ? "아직 모은 글이 없음. 다음 전체 수집 때 채워짐." : "조건에 맞는 글이 없음."}</Empty>
      ) : (
        <>
          <div className="flex flex-wrap gap-1 text-xs">
            {companies.map(([name, list]) => (
              <a key={name} href={`#${encodeURIComponent(name)}`} className="rounded border border-zinc-200 px-2 py-0.5 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900">
                {name} {list.length}
              </a>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {companies.map(([name, list]) => (
              <div key={name} id={encodeURIComponent(name)} className="scroll-mt-4">
                <Card title={`${name} · ${list.length}건`}>
                  <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
                    {list.map((c) => (
                      <NoteItem key={c.id} c={c} />
                    ))}
                  </ul>
                </Card>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
