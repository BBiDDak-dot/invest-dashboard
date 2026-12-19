import "server-only";
import { select } from "@/lib/db";
import type { MacroRow } from "@/lib/queries";
import {
  daysAgo,
  getAi,
  getCalendarEvents,
  getCallNotes,
  getEarnings,
  getFlows,
  getMacro,
  getNewsClips,
  getNewsNotes,
  getPortfolio,
  getSignalDisclosures,
  getStockFlows,
} from "@/lib/queries";
import { kstToday } from "@/lib/format";
import { getEvents, getScan } from "@/lib/research";
import type { NoteBlock, NoteTarget, WeeklyNote } from "@/lib/notes";

const n1 = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? "-" : v.toLocaleString("en-US", { maximumFractionDigits: d }));

// 지표 하나: 최신값과 1주·1개월·3개월·1년 전 값
function seriesLine(r: MacroRow) {
  const h = r.history;
  const last = h.at(-1);
  if (!last) return null;
  const at = (days: number) => {
    const d = new Date(new Date(last.date).getTime() - days * 86400_000).toISOString().slice(0, 10);
    return [...h].reverse().find((o) => o.date <= d)?.value;
  };
  const parts = [
    ["1주 전", at(7)],
    ["1개월 전", at(30)],
    ["3개월 전", at(91)],
    ["1년 전", at(365)],
  ]
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k} ${n1(v as number, 2)}`);
  return `- ${r.name}${r.unit ? ` (${r.unit})` : ""}: ${n1(last.value, 2)} @${last.date}${parts.length ? ` | ${parts.join(", ")}` : ""}`;
}

const safe = async <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);

// 사이트에 쌓인 데이터를 AI가 읽을 수 있게 한 덩어리 글로 정리
export async function siteDigest(): Promise<string> {
  const today = kstToday();
  const [macro, ai, pf, kospi, kosdaq, stockFlows, earnings, clips, signals, calls, reports, memos, calendar] = await Promise.all([
    safe(getMacro(400), []),
    safe(getAi(), []),
    getPortfolio(),
    safe(getFlows("KOSPI", 40), []),
    safe(getFlows("KOSDAQ", 40), []),
    safe(getStockFlows(5), null),
    safe(getEarnings(21), []),
    safe(getNewsClips(7), []),
    safe(getSignalDisclosures(7), []),
    safe(getCallNotes(), null),
    safe(select<{ report_date: string; title: string | null; summary: string }>("reports", `select=report_date,title,summary&report_date=gte.${daysAgo(10)}&order=report_date.desc&limit=12`), []),
    safe(getNewsNotes(), []),
    safe(getCalendarEvents(today, daysAgo(-10)), { rows: [], missing: true }),
  ]);

  const out: string[] = [`# 삐딱인베스팅 데이터 (${today} 기준)`];

  // 포트폴리오·관심종목
  out.push(`\n## 내 포트폴리오 (총 ${n1(pf.total / 1e4, 0)}만원, 현금 ${n1(pf.total ? (pf.cash / pf.total) * 100 : 0)}%)`);
  for (const h of pf.holdings)
    out.push(
      `- ${h.starred ? "★" : ""}${h.name}(${h.ticker}, ${h.market}${h.sector ? `, ${h.sector}` : ""}): 비중 ${n1(h.weight)}%, 수익률 ${n1(h.returnPct)}%, 현재가 ${n1(h.latest?.close, 2)}, 목표가 ${n1(h.target_price, 2)}(상승여력 ${n1(h.upside)}%), Fwd PER ${n1(h.fwd_pe)}${h.idea ? ` | 아이디어: ${h.idea}` : ""}${h.risk ? ` | 리스크: ${h.risk}` : ""}${h.sell_signal ? ` | 매도 신호: ${h.sell_signal}` : ""}`,
    );
  const others = pf.rows.filter((r) => !(r.quantity && r.quantity > 0));
  if (others.length) {
    out.push(`\n## 관심종목(미보유)`);
    for (const r of others) out.push(`- ${r.starred ? "★" : ""}${r.name}(${r.ticker}${r.sector ? `, ${r.sector}` : ""}): 현재가 ${n1(r.latest?.close, 2)}, 상승여력 ${n1(r.upside)}%${r.idea ? ` | ${r.idea}` : ""}`);
  }

  // 지표
  const group = (title: string, rows: MacroRow[]) => {
    const lines = rows.map(seriesLine).filter(Boolean) as string[];
    if (lines.length) out.push(`\n## ${title}`, ...lines);
  };
  const id = (r: MacroRow) => r.series_id;
  group("매크로 경제 지표", macro.filter((r) => !/^(CNN|FG|KOFIA|MDD|VAL|SHIP|HORMUZ|CURVE|OIL):/.test(id(r)) && !/^YF:(BZ|RB|HO)=F$/.test(id(r))));
  group("지수 밸류에이션", macro.filter((r) => id(r).startsWith("VAL:")));
  group("심리 지표 (공포탐욕·MDD)", macro.filter((r) => /^(CNN|FG|MDD):/.test(id(r))));
  group("수급 (신용융자 잔고)", macro.filter((r) => id(r).startsWith("KOFIA:")));
  group("에너지·해운", macro.filter((r) => /^(SHIP|HORMUZ):/.test(id(r)) || /^YF:(BZ|RB|HO)=F$/.test(id(r))));
  group("AI 사이클 (토큰·CAPEX·TSMC·Ramp)", ai);

  // 수급
  const flowSum = (rows: typeof kospi, days: number) => {
    const s = rows.slice(-days);
    const sum = (k: "individual" | "foreigner" | "institution") => s.reduce((a, r) => a + (r[k] ?? 0), 0);
    return `개인 ${n1(sum("individual"), 0)}, 외국인 ${n1(sum("foreigner"), 0)}, 기관 ${n1(sum("institution"), 0)}`;
  };
  out.push(`\n## 시장 수급 (억원 순매수)`);
  for (const [name, rows] of [["KOSPI", kospi], ["KOSDAQ", kosdaq]] as const)
    if (rows.length) out.push(`- ${name} 최근 5일: ${flowSum(rows, 5)} / 20일: ${flowSum(rows, 20)}`);
  if (stockFlows) {
    const by = new Map<string, { name: string; f: number; i: number }>();
    for (const r of stockFlows.rows) {
      const e = by.get(r.code) ?? { name: r.name, f: 0, i: 0 };
      e.f += r.foreigner ?? 0;
      e.i += r.institution ?? 0;
      by.set(r.code, e);
    }
    const top = (k: "f" | "i") => [...by.values()].sort((a, b) => b[k] - a[k]).slice(0, 10).map((e) => `${e.name} ${n1(e[k] / 1e8, 0)}억`).join(", ");
    out.push(`- 종목별 ${stockFlows.from}~${stockFlows.to} 외국인 순매수 상위: ${top("f")}`, `- 같은 기간 기관 순매수 상위: ${top("i")}`);
  }

  // 실적
  const grow = earnings.filter((e) => (e.revenue_yoy ?? 0) > 0 && ((e.op_yoy ?? 0) > 0 || e.op_turn) && ((e.ni_yoy ?? 0) > 0 || e.ni_turn));
  const seen = new Set<string>();
  const growU = grow.filter((e) => !seen.has(e.corp_name) && seen.add(e.corp_name)).slice(0, 40);
  if (growU.length) {
    out.push(`\n## 최근 3주 국내 실적 발표 중 매출·영업이익·순이익 YoY 모두 증가 (억원)`);
    for (const e of growU) out.push(`- ${e.corp_name} ${e.period ?? ""}: 매출 ${n1(e.revenue, 0)}(YoY ${n1(e.revenue_yoy)}%), 영업이익 ${n1(e.op, 0)}(YoY ${e.op_turn ?? `${n1(e.op_yoy)}%`})`);
  }

  // 공시·뉴스·컨콜·리포트
  if (signals.length) {
    out.push(`\n## 최근 1주 시그널 공시 (내부자 매매·자사주·수주 등)`);
    for (const s of signals.slice(0, 50)) out.push(`- ${s.date} ${s.corp_name} [${s.category}] ${s.title}${s.note ? ` (${s.note})` : ""}`);
  }
  const goodClips = clips.filter((c) => (c.score ?? 0) >= 2).slice(0, 50);
  if (goodClips.length) {
    out.push(`\n## 최근 1주 산업 클리핑 (산업 구조 변화 기사)`);
    for (const c of goodClips) out.push(`- [${c.industry ?? c.category ?? ""}] ${c.title_ko ?? c.title}${c.what ? ` — ${c.what}` : ""}`);
  }
  const recentCalls = (calls ?? []).filter((c) => (c.published_at ?? "") >= daysAgo(14)).slice(0, 15);
  if (recentCalls.length) {
    out.push(`\n## 최근 2주 컨콜·IR 후기`);
    for (const c of recentCalls) out.push(`- ${c.company ?? ""} ${c.kind ?? ""}: ${(c.points ?? []).slice(0, 4).join(" / ")}`);
  }
  const recentMemos = memos.filter((m) => m.updated_at >= daysAgo(7));
  if (recentMemos.length) {
    out.push(`\n## 이번 주 내가 뉴스에 단 메모`);
    for (const m of recentMemos.slice(0, 20)) out.push(`- ${m.title}: ${m.note.slice(0, 400)}`);
  }
  if (reports.length) {
    out.push(`\n## 최근 증권사 리포트·유튜브 요약 (사이트에서 요약한 것)`);
    for (const r of reports) out.push(`### ${r.report_date} ${r.title ?? ""}\n${r.summary.replace(/```chart[\s\S]*?```/g, "").slice(0, 2500)}`);
  }
  // AI 리서치: 이번 주 전수 스캔 상위 20, 최근 1주 이벤트 딥다이브
  const [scan, events] = await Promise.all([safe(getScan(), null), safe(getEvents(30), [])]);
  const top = (scan?.rows ?? []).filter((r) => r.rank).sort((a, b) => a.rank! - b.rank!);
  if (top.length) {
    out.push(`\n## 주간 종목 전수 스캔 상위 20 (${scan!.run?.week_start} 주, 관심종목 밖 신규 후보)`);
    for (const r of top) out.push(`- ${r.rank}. ${r.name}(${r.ticker}, ${r.market}) ${r.claude_score ?? r.gemini_score}점 ${r.verdict ?? ""}: ${r.line ?? r.gemini_reason ?? ""}`);
  }
  const recentEvents = events.filter((e) => e.date >= daysAgo(7));
  if (recentEvents.length) {
    out.push(`\n## 최근 1주 이벤트 딥다이브 (보유·관심종목)`);
    for (const e of recentEvents) out.push(`- ${e.date} ${e.name} [${e.kind}] 영향 ${e.impact ?? "-"}·중요도 ${e.severity ?? "-"}·${e.action ?? ""}: ${e.headline ?? e.trigger ?? ""}`);
  }
  if (calendar.rows.length) {
    out.push(`\n## 앞으로 10일 일정`);
    for (const e of calendar.rows) out.push(`- ${e.date}${e.time_kst ? ` ${e.time_kst}` : ""} [${e.category}] ${e.title}`);
  }
  return out.join("\n");
}

// 노트 본문을 글로. 사진 자리는 [사진 n]으로 표시해 모델이 첨부 사진과 짝지을 수 있게 함
export function noteText(note: Pick<WeeklyNote, "title" | "week_start" | "blocks" | "targets">, current: Record<string, number | null>) {
  let img = 0;
  const body = note.blocks
    .map((b: NoteBlock) => {
      if (b.type === "heading") return `\n## ${b.text}`;
      if (b.type === "text") return b.text;
      img++;
      return `[사진 ${img}]${b.caption ? ` ${b.caption}` : ""}`;
    })
    .join("\n");
  const rows = note.targets.map((t: NoteTarget) => {
    const cur = current[t.ticker];
    return `| ${t.name}${t.market !== "CASH" ? ` (${t.ticker})` : ""} | ${cur != null ? cur.toFixed(1) : "-"}% | ${t.target ?? "-"}% | ${t.memo ?? ""} |`;
  });
  return `# ${note.title ?? ""} (주 시작 ${note.week_start})\n${body}\n\n## 목표 포트폴리오 비중\n| 종목 | 현재 | 목표 | 메모 |\n|---|---|---|---|\n${rows.join("\n")}`;
}
