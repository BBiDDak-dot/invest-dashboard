import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { select, selectAll, type Disclosure, type EarningsReport, type EarningsRow, type Financial, type MarketFlow, type SignalDisclosure, type StockFlow, type UsEarningsRow, type WatchItem } from "@/lib/db";
import { kstToday } from "@/lib/format";
import { liveQuotes } from "@/lib/live";
import { noteText } from "@/lib/noteContext";
import type { WeeklyNote } from "@/lib/notes";
import { getPbrBand } from "@/lib/pbrBand";
import { daysAgo, getAi, getCalendarEvents, getExports, getMacro, getPortfolio, isCredit, isMdd, isOil, isSentiment, isShip, isHormuz, isValuation, type MacroRow } from "@/lib/queries";

// 대화형 애널리스트가 쓰는 도구. 모두 읽기 전용이며 결과는 모델이 읽기 쉬운 짧은 글로 돌려줌.

const n = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(Number(v)) ? "-" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
const pct = (a: number | null | undefined, b: number | null | undefined) => (a != null && b ? `${n((a / b - 1) * 100)}%` : "-");
// PostgREST ilike 패턴에 넣을 검색어 (예약 문자 제거)
const kw = (s: unknown) => String(s ?? "").replace(/[*,()%\\"'.:]/g, " ").trim().slice(0, 40);
const like = (s: string) => encodeURIComponent(`*${s}*`);
const clampInt = (v: unknown, lo: number, hi: number, def: number) => {
  const x = Math.round(Number(v));
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : def;
};
const isTableMissing = (e: unknown) => /PGRST205|42P01|does not exist|Could not find the table/.test(String(e));

type Def = Anthropic.Beta.BetaTool & { label: string };

export const TOOLS: Def[] = [
  {
    name: "find_stock",
    label: "종목 찾기",
    description: "종목명 일부나 티커로 종목을 찾음. 관심종목(내가 추적하는 종목) 여부와 시장(KR/US), 티커를 돌려줌. 국내 티커는 6자리 코드. 종목 질문인데 티커를 모르면 먼저 호출.",
    input_schema: { type: "object", properties: { query: { type: "string", description: "종목명 또는 티커, 예: 하이닉스, NVDA" } }, required: ["query"] },
  },
  {
    name: "get_portfolio",
    label: "포트폴리오 조회",
    description: "내 보유 종목(비중·수익률·현재가·목표가·상승여력·투자 아이디어·리스크·매도 신호), 현금, 미보유 관심종목 목록. 현재가는 실시간.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_stock",
    label: "종목 데이터 조회",
    description:
      "종목 하나의 사이트 데이터. sections로 필요한 것만 고를 수 있음(생략 시 전부): price(현재가·기간 수익률·52주 고저), financials(분기 매출·영업이익·부채비율, 관심종목만), pbr_band(12M Fwd PBR 밴드 위치, 국내 관심종목만), flows(외국인·기관 순매수, 국내 시총 상위 350만), disclosures(최근 공시·내부자 매매), earnings(최근 잠정실적·실적 분석 리포트), reports(사이트에 올린 증권사 리포트·유튜브 요약 중 이 종목 언급분).",
    input_schema: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "티커 (국내 6자리 코드, 미국 심볼)" },
        sections: { type: "array", items: { type: "string", enum: ["price", "financials", "pbr_band", "flows", "disclosures", "earnings", "reports"] } },
      },
      required: ["ticker"],
    },
  },
  {
    name: "get_indicators",
    label: "지표 조회",
    description:
      "사이트 지표의 최신값과 1주·1개월·3개월·1년 전 값. group: macro(미국 금리·물가·PMI·고용·환율), valuation(KOSPI·KOSDAQ·S&P500·NDX PER/PBR), sentiment(공포탐욕·지수 MDD·신용융자 잔고), energy(유가·석유제품·해운 운임·호르무즈), ai(OpenRouter 토큰·빅테크 CAPEX·TSMC 월매출·Ramp AI), exports(한국 품목별 수출). 각 줄 앞 [ID]는 get_indicator_history에 씀.",
    input_schema: {
      type: "object",
      properties: { group: { type: "string", enum: ["macro", "valuation", "sentiment", "energy", "ai", "exports"] } },
      required: ["group"],
    },
  },
  {
    name: "get_indicator_history",
    label: "지표 추이 조회",
    description: "지표 하나의 긴 추이(최대 20년). 기간이 길면 월별·주별로 줄여서 돌려줌. series_id는 get_indicators 결과의 [ID].",
    input_schema: {
      type: "object",
      properties: { series_id: { type: "string" }, years: { type: "number", description: "기본 3" } },
      required: ["series_id"],
    },
  },
  {
    name: "get_market_flows",
    label: "시장 수급 조회",
    description: "KOSPI·KOSDAQ 개인·외국인·기관 순매수(억원) 기간 합계와 최근 일별, 그리고 기간 중 종목별 외국인·기관 순매수 상위·하위.",
    input_schema: { type: "object", properties: { days: { type: "number", description: "영업일 수, 기본 20" } } },
  },
  {
    name: "get_earnings_screen",
    label: "실적 스크리닝 조회",
    description: "최근 실적 발표 중 매출·영업이익·순이익 YoY가 모두 증가(흑자전환 포함)한 기업 목록. 국내는 억원(잠정실적 공시 기준), 미국은 백만$(SEC, 매출 1억$ 이상).",
    input_schema: {
      type: "object",
      properties: { market: { type: "string", enum: ["KR", "US"] }, days: { type: "number", description: "기본 30" } },
      required: ["market"],
    },
  },
  {
    name: "get_disclosures",
    label: "공시 조회",
    description: "scope=signal: 코스피·코스닥 전체 시그널 공시(내부자 매수·매도, 자사주, 수주, 유상증자 등 분류). scope=watchlist: 내 관심종목 공시(DART·SEC).",
    input_schema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["signal", "watchlist"] },
        days: { type: "number", description: "기본 7" },
        category: { type: "string", description: "signal일 때 분류 이름 일부로 거름(선택), 예: 내부자" },
      },
      required: ["scope"],
    },
  },
  {
    name: "search_news",
    label: "뉴스·컨콜 검색",
    description: "사이트에 쌓인 산업 클리핑 기사(산업 구조 변화 위주로 선별), 컨콜·IR 후기, 내가 뉴스에 단 메모를 검색. keyword 없으면 최근 것.",
    input_schema: {
      type: "object",
      properties: { keyword: { type: "string" }, days: { type: "number", description: "기본 14" } },
    },
  },
  {
    name: "get_reports",
    label: "리포트 요약 조회",
    description: "사이트에서 요약해 둔 증권사 리포트 PDF·유튜브 요약. keyword로 제목·본문 검색(선택).",
    input_schema: {
      type: "object",
      properties: { keyword: { type: "string" }, days: { type: "number", description: "기본 60" } },
    },
  },
  {
    name: "get_weekly_notes",
    label: "주간 노트 조회",
    description: "내가 쓴 주간 투자 노트(전략·목표 비중)와 AI 리뷰 결론. 최근 것부터.",
    input_schema: { type: "object", properties: { count: { type: "number", description: "기본 1, 최대 4" } } },
  },
  {
    name: "get_calendar",
    label: "일정 조회",
    description: "FOMC·CPI·고용 발표, 주요 기업 실적 발표, 행사 일정 (KST).",
    input_schema: { type: "object", properties: { days: { type: "number", description: "오늘부터 며칠, 기본 14" } } },
  },
];

export const toolLabel = (name: string) => TOOLS.find((t) => t.name === name)?.label ?? name;

// 모델에 보내는 도구 정의 (label은 화면 표시용이라 뺌)
export const toolParams = (): Anthropic.Beta.BetaTool[] => TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));

// ---------- 실행 ----------

type Input = Record<string, unknown>;

export async function runTool(name: string, input: Input): Promise<string> {
  switch (name) {
    case "find_stock":
      return findStock(kw(input.query));
    case "get_portfolio":
      return portfolio();
    case "get_stock":
      return stock(String(input.ticker ?? "").trim().toUpperCase(), Array.isArray(input.sections) ? input.sections.map(String) : null);
    case "get_indicators":
      return indicators(String(input.group ?? "macro"));
    case "get_indicator_history":
      return indicatorHistory(String(input.series_id ?? ""), clampInt(input.years, 1, 20, 3));
    case "get_market_flows":
      return marketFlows(clampInt(input.days, 1, 250, 20));
    case "get_earnings_screen":
      return earningsScreen(input.market === "US" ? "US" : "KR", clampInt(input.days, 1, 120, 30));
    case "get_disclosures":
      return disclosures(input.scope === "watchlist" ? "watchlist" : "signal", clampInt(input.days, 1, 90, 7), kw(input.category));
    case "search_news":
      return searchNews(kw(input.keyword), clampInt(input.days, 1, 180, 14));
    case "get_reports":
      return reports(kw(input.keyword), clampInt(input.days, 1, 365, 60));
    case "get_weekly_notes":
      return weeklyNotes(clampInt(input.count, 1, 4, 1));
    case "get_calendar":
      return calendar(clampInt(input.days, 1, 60, 14));
    default:
      throw new Error(`알 수 없는 도구: ${name}`);
  }
}

async function findStock(q: string) {
  if (!q) return "검색어가 비어 있음";
  const tq = encodeURIComponent(q.toUpperCase());
  const [watch, secs] = await Promise.all([
    select<WatchItem>("watchlist", `select=ticker,market,name,sector,quantity&or=(name.ilike.${like(q)},ticker.eq.${tq})&limit=10`),
    select<{ ticker: string; market: string; name: string }>("securities", `select=ticker,market,name&or=(name.ilike.${like(q)},ticker.eq.${tq})&limit=10`),
  ]);
  const lines = watch.map((w) => `- ${w.name} (${w.ticker}, ${w.market}) — 관심종목${(w.quantity ?? 0) > 0 ? "·보유 중" : ""}${w.sector ? `, ${w.sector}` : ""}`);
  for (const s of secs) if (!watch.some((w) => w.ticker === s.ticker)) lines.push(`- ${s.name} (${s.ticker}, ${s.market}) — 관심종목 아님(가격·재무·PBR 밴드 데이터 없음)`);
  return lines.length ? lines.join("\n") : `"${q}"에 맞는 종목 없음`;
}

async function portfolio() {
  const pf = await getPortfolio();
  const out = [`총자산 ${n(pf.total / 1e4, 0)}만원, 현금 ${n(pf.cash / 1e4, 0)}만원(${n(pf.total ? (pf.cash / pf.total) * 100 : 0)}%), 원/달러 ${n(pf.fx?.value, 1)}`, "", "## 보유 종목"];
  for (const h of pf.holdings)
    out.push(
      `- ${h.starred ? "★" : ""}${h.name}(${h.ticker}, ${h.market}${h.sector ? `, ${h.sector}` : ""}): 비중 ${n(h.weight)}%, 평단 ${n(h.avg_price, 2)}, 현재가 ${n(h.latest?.close, 2)}(${h.latest?.date ?? "-"}), 수익률 ${n(h.returnPct)}%, 목표가 ${n(h.target_price, 2)}(상승여력 ${n(h.upside)}%), Fwd PER ${n(h.fwd_pe)}${h.idea ? ` | 아이디어: ${h.idea}` : ""}${h.risk ? ` | 리스크: ${h.risk}` : ""}${h.sell_signal ? ` | 매도 신호: ${h.sell_signal}` : ""}`,
    );
  const others = pf.rows.filter((r) => !((r.quantity ?? 0) > 0));
  if (others.length) {
    out.push("", "## 관심종목(미보유)");
    for (const r of others) out.push(`- ${r.starred ? "★" : ""}${r.name}(${r.ticker}, ${r.market}${r.sector ? `, ${r.sector}` : ""}): 현재가 ${n(r.latest?.close, 2)}, 목표가 ${n(r.target_price, 2)}(상승여력 ${n(r.upside)}%)${r.idea ? ` | ${r.idea}` : ""}`);
  }
  out.push("", "★ = 톱픽");
  return out.join("\n");
}

const ALL_SECTIONS = ["price", "financials", "pbr_band", "flows", "disclosures", "earnings", "reports"];

async function stock(ticker: string, sections: string[] | null) {
  if (!/^[A-Z0-9.\-]{1,12}$/.test(ticker)) return "티커 형식이 맞지 않음. find_stock으로 먼저 찾을 것";
  const want = new Set(sections?.length ? sections : ALL_SECTIONS);
  const t = encodeURIComponent(ticker);
  const [item] = await select<WatchItem>("watchlist", `select=*&ticker=eq.${t}`);
  const [sec] = item ? [null] : await select<{ ticker: string; market: "KR" | "US"; name: string }>("securities", `select=ticker,market,name&ticker=eq.${t}`);
  const market = item?.market ?? sec?.market ?? (/^\d{6}$/.test(ticker) ? "KR" : "US");
  const name = item?.name ?? sec?.name ?? ticker;
  const out = [`# ${name} (${ticker}, ${market})${item ? " — 관심종목" : " — 관심종목 아님"}`];
  if (item) {
    const held = (item.quantity ?? 0) > 0;
    out.push(
      `보유: ${held ? `${n(item.quantity, 4)}주, 평단 ${n(item.avg_price, 2)}` : "없음"} | 목표가 ${n(item.target_price, 2)} | Fwd PER(직접 입력) ${n(item.fwd_pe)} | 섹터 ${item.sector ?? "-"}${item.starred ? " | ★톱픽" : ""}`,
    );
    if (item.idea) out.push(`투자 아이디어: ${item.idea}`);
    if (item.risk) out.push(`리스크: ${item.risk}`);
    if (item.sell_signal) out.push(`매도 신호: ${item.sell_signal}`);
  }

  const parts = await Promise.all([
    want.has("price") ? priceSection(ticker, market, !!item).catch((e) => `## 가격\n조회 실패: ${e}`) : null,
    want.has("financials") && item ? financialSection(ticker).catch((e) => `## 재무\n조회 실패: ${e}`) : null,
    want.has("pbr_band") && market === "KR" && item ? pbrSection(ticker).catch((e) => `## PBR 밴드\n조회 실패: ${e}`) : null,
    want.has("flows") && market === "KR" ? flowSection(ticker).catch((e) => `## 수급\n조회 실패: ${e}`) : null,
    want.has("disclosures") ? disclosureSection(ticker, market).catch((e) => `## 공시\n조회 실패: ${e}`) : null,
    want.has("earnings") ? earningsSection(ticker, market).catch((e) => `## 실적\n조회 실패: ${e}`) : null,
    want.has("reports") ? reportSection(name).catch((e) => `## 리포트\n조회 실패: ${e}`) : null,
  ]);
  out.push(...parts.filter((p): p is string => !!p));
  if (!item && want.has("financials")) out.push("## 재무\n관심종목이 아니라 분기 재무·PBR 밴드 데이터는 수집하지 않음");
  return out.join("\n\n");
}

async function priceSection(ticker: string, market: "KR" | "US", watched: boolean) {
  const [hist, live] = await Promise.all([
    watched ? select<{ date: string; close: number }>("prices", `select=date,close&ticker=eq.${encodeURIComponent(ticker)}&date=gte.${daysAgo(400)}&order=date`) : Promise.resolve([]),
    liveQuotes([{ ticker, market }]).catch(() => new Map()),
  ]);
  const lq = live.get(ticker);
  const rows = hist.map((h) => ({ date: h.date, close: Number(h.close) }));
  if (lq && (!rows.length || rows.at(-1)!.date < lq.date)) rows.push({ date: lq.date, close: Number(lq.close) });
  else if (lq && rows.length) rows[rows.length - 1] = { date: rows.at(-1)!.date, close: Number(lq.close) };
  const last = rows.at(-1);
  if (!last) return "## 가격\n가격 데이터 없음";
  const at = (days: number) => {
    const d = new Date(Date.parse(last.date) - days * 86400_000).toISOString().slice(0, 10);
    return [...rows].reverse().find((r) => r.date <= d)?.close;
  };
  const yr = rows.filter((r) => r.date >= new Date(Date.parse(last.date) - 365 * 86400_000).toISOString().slice(0, 10)).map((r) => r.close);
  const lines = [`## 가격 (${market === "KR" ? "원" : "$"})`, `현재가 ${n(last.close, 2)} @${last.date}${lq ? " (실시간)" : ""}`];
  if (rows.length > 5) {
    lines.push(`수익률: 1주 ${pct(last.close, at(7))}, 1개월 ${pct(last.close, at(30))}, 3개월 ${pct(last.close, at(91))}, 6개월 ${pct(last.close, at(182))}, 1년 ${pct(last.close, at(365))}`);
    const hi = Math.max(...yr), lo = Math.min(...yr);
    lines.push(`52주 최고 ${n(hi, 2)}(현재 ${pct(last.close, hi)}), 최저 ${n(lo, 2)}(현재 ${pct(last.close, lo)})`);
    const ma = (k: number) => (rows.length >= k ? rows.slice(-k).reduce((a, r) => a + r.close, 0) / k : null);
    lines.push(`이동평균: 20일 ${n(ma(20), 2)}, 60일 ${n(ma(60), 2)}, 120일 ${n(ma(120), 2)}`);
  }
  return lines.join("\n");
}

async function financialSection(ticker: string) {
  const fin = await select<Financial>("financials_quarterly", `select=*&ticker=eq.${encodeURIComponent(ticker)}&order=period_end.desc&limit=8`);
  if (!fin.length) return "## 분기 재무\n데이터 없음";
  const cur = fin[0].currency ?? "";
  const [div, unit] = cur === "KRW" ? [1e8, "억원"] : [1e6, `백만 ${cur}`];
  const v = (x: number | null) => (x == null ? "-" : n(Number(x) / div, 0));
  const lines = [`## 분기 재무 (${unit}, 분기 단독)`, "| 분기말 | 매출 | 영업이익 | 영업이익률 |", "|---|---|---|---|"];
  for (const f of [...fin].reverse()) lines.push(`| ${f.period_end} | ${v(f.revenue)} | ${v(f.operating_income)} | ${f.revenue && f.operating_income != null ? n((f.operating_income / f.revenue) * 100) + "%" : "-"} |`);
  const bs = fin.find((f) => f.total_equity);
  if (bs?.total_equity) lines.push(`부채비율 ${n(((bs.total_liabilities ?? 0) / bs.total_equity) * 100, 0)}% (${bs.period_end})`);
  return lines.join("\n");
}

async function pbrSection(ticker: string) {
  const live = await liveQuotes([{ ticker, market: "KR" }]).catch(() => new Map());
  const band = await getPbrBand(ticker, live.get(ticker)?.close);
  if (!band?.current || !band.stats) return "## PBR 밴드\nBPS 데이터 없음";
  const c = band.current;
  const est = band.bps.filter((b) => b.estimate).map((b) => `${b.fy_end.slice(0, 4)}E ${n(b.bps, 0)}`);
  const act = band.bps.filter((b) => !b.estimate).slice(-3).map((b) => `${b.fy_end.slice(0, 4)} ${n(b.bps, 0)}`);
  return [
    `## ${band.mode === "fwd" ? "12M Fwd" : "Trailing(컨센서스 없음)"} PBR 밴드 (${band.years}년 주간)`,
    `현재 PBR ${n(c.pbr, 2)}배 (주가 ${n(c.close, 0)} / BPS ${n(c.bps, 0)}, ${c.date})`,
    `기간 최저 ${n(band.stats.min, 2)} · 평균 ${n(band.stats.avg, 2)} · 최고 ${n(band.stats.max, 2)}배, 현재 위치 하위 ${n(c.percentile, 0)}% (0%=역사적 저평가)`,
    `평균 PBR 적용 시 주가 ${n(band.stats.avg * c.bps, 0)}, 최고 PBR 적용 시 ${n(band.stats.max * c.bps, 0)}`,
    `BPS 실적: ${act.join(", ") || "-"} / 추정: ${est.join(", ") || "없음"}${band.flatTail ? " (마지막 추정치 이후는 같은 값으로 가정)" : ""}`,
  ].join("\n");
}

async function flowSection(code: string) {
  const rows = await select<StockFlow & { close: number | null }>("stock_flows", `select=date,foreigner,institution,close&code=eq.${encodeURIComponent(code)}&order=date.desc&limit=120`);
  if (!rows.length) return "## 종목 수급\n데이터 없음 (시총 상위 350종목만 수집)";
  const sum = (k: "foreigner" | "institution", d: number) => n(rows.slice(0, d).reduce((a, r) => a + Number(r[k] ?? 0), 0) / 1e8, 0);
  const lines = [`## 종목 수급 (억원 순매수, 수량×종가 추정, 최신 ${rows[0].date})`];
  for (const d of [5, 20, 60, 120]) if (rows.length >= Math.min(d, 5)) lines.push(`- 최근 ${d}일: 외국인 ${sum("foreigner", d)}, 기관 ${sum("institution", d)}`);
  lines.push("최근 10일: " + rows.slice(0, 10).map((r) => `${r.date.slice(5)} 외${n(Number(r.foreigner ?? 0) / 1e8, 0)}/기${n(Number(r.institution ?? 0) / 1e8, 0)}`).join(", "));
  return lines.join("\n");
}

async function disclosureSection(ticker: string, market: "KR" | "US") {
  const t = encodeURIComponent(ticker);
  const [mine, signals] = await Promise.all([
    select<Disclosure>("disclosures", `select=date,title&ticker=eq.${t}&order=date.desc&limit=12`).catch(() => []),
    market === "KR" ? select<SignalDisclosure>("signal_disclosures", `select=date,category,title,note,direction&stock_code=eq.${t}&date=gte.${daysAgo(180)}&order=date.desc&limit=20`).catch(() => []) : Promise.resolve([]),
  ]);
  if (!mine.length && !signals.length) return "## 공시\n최근 공시 데이터 없음";
  const lines = ["## 공시"];
  for (const d of mine) lines.push(`- ${d.date} ${d.title}`);
  if (signals.length) {
    lines.push("시그널 공시(최근 6개월):");
    for (const s of signals) lines.push(`- ${s.date} [${s.category}] ${s.title}${s.note ? ` (${s.note})` : ""}`);
  }
  return lines.join("\n");
}

async function earningsSection(ticker: string, market: "KR" | "US") {
  const t = encodeURIComponent(ticker);
  const lines = ["## 최근 실적 발표"];
  let keys: string[] = [];
  if (market === "KR") {
    const rows = await select<EarningsRow>("earnings_screen", `select=*&stock_code=eq.${t}&order=date.desc&limit=6`);
    const seen = new Set<string>();
    for (const e of rows) {
      if (seen.has(e.period ?? e.id)) continue;
      seen.add(e.period ?? e.id);
      lines.push(`- ${e.date} ${e.period ?? ""} (억원): 매출 ${n(e.revenue, 0)} YoY ${e.revenue_turn ?? `${n(e.revenue_yoy)}%`}, 영업이익 ${n(e.op, 0)} YoY ${e.op_turn ?? `${n(e.op_yoy)}%`}, 순이익 ${n(e.ni, 0)} YoY ${e.ni_turn ?? `${n(e.ni_yoy)}%`}`);
      keys.push(`kr-${e.id}`);
    }
  } else {
    const rows = await select<UsEarningsRow>("us_earnings", `select=*&ticker=eq.${t}&order=period.desc&limit=4`);
    for (const e of rows) {
      lines.push(`- ${e.period} (제출 ${e.filed ?? "-"}, 백만$): 매출 ${n(e.revenue, 0)} YoY ${n(e.revenue_yoy)}%, 영업이익 ${n(e.op, 0)} YoY ${e.op_turn ?? `${n(e.op_yoy)}%`}, 순이익 ${n(e.ni, 0)} YoY ${e.ni_turn ?? `${n(e.ni_yoy)}%`}`);
      keys.push(`us-${e.cik}-${e.period}`);
    }
  }
  if (lines.length === 1) return "## 최근 실적 발표\n실적 스크리닝 데이터 없음";
  keys = keys.slice(0, 3);
  const reps = await select<EarningsReport>("earnings_reports", `select=id,period,body&id=in.(${keys.map((k) => `"${k}"`).join(",")})`).catch(() => []);
  const rep = reps.sort((a, b) => keys.indexOf(a.id) - keys.indexOf(b.id))[0];
  if (rep) lines.push(`\n### 실적 분석 리포트 (${rep.period ?? ""}, 사이트 AI 작성)\n${rep.body.slice(0, 3500)}`);
  return lines.join("\n");
}

async function reportSection(name: string) {
  const q = kw(name);
  if (!q) return null;
  const rows = await select<{ report_date: string; title: string | null; summary: string }>(
    "reports",
    `select=report_date,title,summary&or=(title.ilike.${like(q)},summary.ilike.${like(q)})&order=report_date.desc&limit=4`,
  );
  if (!rows.length) return "## 리포트 요약\n이 종목을 언급한 리포트 요약 없음";
  return ["## 리포트 요약 (사이트에 올린 리포트 중 언급분)", ...rows.map((r) => `### ${r.report_date} ${r.title ?? ""}\n${excerpt(r.summary, q, 1800)}`)].join("\n");
}

// 긴 요약에서 검색어 주변만 잘라냄
function excerpt(text: string, q: string, len: number) {
  const t = text.replace(/```chart[\s\S]*?```/g, "");
  if (t.length <= len) return t;
  const i = Math.max(0, t.indexOf(q) - len / 3);
  return (i > 0 ? "…" : "") + t.slice(i, i + len) + "…";
}

// ---------- 지표 ----------

function seriesLine(r: MacroRow) {
  const h = r.history;
  const last = h.at(-1);
  if (!last) return null;
  const at = (days: number) => {
    const d = new Date(Date.parse(last.date) - days * 86400_000).toISOString().slice(0, 10);
    return [...h].reverse().find((o) => o.date <= d)?.value;
  };
  const parts = (
    [
      ["1주", at(7)],
      ["1개월", at(30)],
      ["3개월", at(91)],
      ["1년", at(365)],
    ] as const
  )
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k} 전 ${n(v, 2)}`);
  return `- [${r.series_id}] ${r.name}${r.unit ? ` (${r.unit})` : ""}: ${n(last.value, 2)} @${last.date}${parts.length ? ` | ${parts.join(", ")}` : ""}`;
}

async function groupRows(group: string, years = 2): Promise<MacroRow[]> {
  const days = Math.round(years * 365) + 10;
  if (group === "ai") return getAi();
  if (group === "exports") return getExports();
  const rows = await getMacro(days);
  const id = (r: MacroRow) => r.series_id;
  if (group === "valuation") return rows.filter((r) => isValuation(id(r)));
  if (group === "sentiment") return rows.filter((r) => isSentiment(id(r)) || isCredit(id(r)) || isMdd(id(r)));
  if (group === "energy") return rows.filter((r) => isOil(id(r)) || isShip(id(r)) || isHormuz(id(r)) || id(r) === "YF:CL=F");
  return rows.filter((r) => !isValuation(id(r)) && !isSentiment(id(r)) && !isCredit(id(r)) && !isMdd(id(r)) && !isOil(id(r)) && !isShip(id(r)) && !isHormuz(id(r)) && !id(r).startsWith("CURVE:"));
}

async function indicators(group: string) {
  const rows = await groupRows(group);
  const lines = rows.map(seriesLine).filter(Boolean);
  return lines.length ? lines.join("\n") : "해당 그룹 지표 없음";
}

async function indicatorHistory(seriesId: string, years: number) {
  if (!/^[A-Za-z0-9:_^=.\-]{2,60}$/.test(seriesId)) return "series_id 형식이 맞지 않음";
  const [meta] = await select<{ name: string; unit: string | null }>("macro_series", `select=name,unit&series_id=eq.${encodeURIComponent(seriesId)}`);
  const obs = await selectAll<{ date: string; value: number }>(
    "macro_observations",
    `select=date,value&series_id=eq.${encodeURIComponent(seriesId)}&date=gte.${daysAgo(Math.round(years * 365))}&order=date`,
  );
  if (!obs.length) return `${seriesId} 데이터 없음`;
  // 120개 안팎으로 줄임: 기간에 맞춰 주별·월별 마지막 값
  const step = obs.length <= 120 ? 1 : Math.ceil(obs.length / 120);
  const pts = obs.filter((_, i) => i % step === 0 || i === obs.length - 1);
  const vals = obs.map((o) => Number(o.value));
  return [
    `${meta?.name ?? seriesId}${meta?.unit ? ` (${meta.unit})` : ""}, ${obs[0].date}~${obs.at(-1)!.date}, 관측 ${obs.length}개${step > 1 ? `(${step}개마다 1개 표시)` : ""}`,
    `기간 최저 ${n(Math.min(...vals), 2)}, 최고 ${n(Math.max(...vals), 2)}, 평균 ${n(vals.reduce((a, b) => a + b, 0) / vals.length, 2)}`,
    pts.map((p) => `${p.date} ${n(p.value, 2)}`).join(", "),
  ].join("\n");
}

// ---------- 수급·실적·공시·뉴스 ----------

async function marketFlows(days: number) {
  const [kospi, kosdaq] = await Promise.all(
    (["KOSPI", "KOSDAQ"] as const).map((m) => select<MarketFlow>("market_flows", `select=*&market=eq.${m}&order=date.desc&limit=${days}`)),
  );
  const out = [`## 시장 수급 (억원 순매수, 최근 ${days}영업일)`];
  for (const [m, rows] of [["KOSPI", kospi], ["KOSDAQ", kosdaq]] as const) {
    if (!rows.length) continue;
    const s = (k: "individual" | "foreigner" | "institution") => n(rows.reduce((a, r) => a + Number(r[k] ?? 0), 0), 0);
    out.push(`- ${m} ${rows.at(-1)!.date}~${rows[0].date}: 개인 ${s("individual")}, 외국인 ${s("foreigner")}, 기관 ${s("institution")}`);
    out.push(`  최근 5일: ${rows.slice(0, 5).map((r) => `${r.date.slice(5)} 개${n(r.individual, 0)}/외${n(r.foreigner, 0)}/기${n(r.institution, 0)}`).join(", ")}`);
  }
  const dates = await select<{ date: string }>("stock_flows", `select=date&code=eq.005930&order=date.desc&limit=${Math.min(days, 60)}`);
  if (dates.length) {
    const from = dates.at(-1)!.date;
    const rows = await selectAll<StockFlow>("stock_flows", `select=code,name,foreigner,institution&date=gte.${from}`);
    const by = new Map<string, { name: string; f: number; i: number }>();
    for (const r of rows) {
      const e = by.get(r.code) ?? { name: r.name, f: 0, i: 0 };
      e.f += Number(r.foreigner ?? 0);
      e.i += Number(r.institution ?? 0);
      by.set(r.code, e);
    }
    const list = [...by.entries()];
    const fmt = (k: "f" | "i", dir: 1 | -1) =>
      [...list].sort((a, b) => dir * (b[1][k] - a[1][k])).slice(0, 10).map(([c, e]) => `${e.name}(${c}) ${n(e[k] / 1e8, 0)}`).join(", ");
    out.push(`\n## 종목별 순매수 (억원, ${from}~${dates[0].date}, 시총 상위 350)`, `- 외국인 상위: ${fmt("f", 1)}`, `- 외국인 하위: ${fmt("f", -1)}`, `- 기관 상위: ${fmt("i", 1)}`, `- 기관 하위: ${fmt("i", -1)}`);
  }
  return out.join("\n");
}

const up = (yoy: number | null, turn: string | null) => (turn ? /흑자/.test(turn) : (yoy ?? 0) > 0);

async function earningsScreen(market: "KR" | "US", days: number) {
  if (market === "KR") {
    const rows = await selectAll<EarningsRow>("earnings_screen", `select=*&date=gte.${daysAgo(days)}&order=date.desc,id.desc`);
    const seen = new Set<string>();
    const hits = rows.filter((e) => up(e.revenue_yoy, e.revenue_turn) && up(e.op_yoy, e.op_turn) && up(e.ni_yoy, e.ni_turn) && !seen.has(e.corp_name + e.period) && seen.add(e.corp_name + e.period));
    if (!hits.length) return `최근 ${days}일 국내 세 지표 동반 성장 기업 없음 (전체 발표 ${rows.length}건)`;
    return [
      `최근 ${days}일 국내 실적 발표 ${rows.length}건 중 매출·영업이익·순이익 YoY 모두 증가 ${hits.length}곳 (억원, 최대 50곳)`,
      ...hits.slice(0, 50).map((e) => `- ${e.date} ${e.corp_name}(${e.stock_code ?? "-"}) ${e.period ?? ""}: 매출 ${n(e.revenue, 0)}(${e.revenue_turn ?? `${n(e.revenue_yoy)}%`}), 영업이익 ${n(e.op, 0)}(${e.op_turn ?? `${n(e.op_yoy)}%`}), 순이익 ${n(e.ni, 0)}(${e.ni_turn ?? `${n(e.ni_yoy)}%`})`),
    ].join("\n");
  }
  const rows = await selectAll<UsEarningsRow>("us_earnings", `select=*&filed=gte.${daysAgo(days)}&revenue=gte.100&order=filed.desc`);
  const hits = rows.filter((e) => up(e.revenue_yoy, null) && up(e.op_yoy, e.op_turn) && up(e.ni_yoy, e.ni_turn)).sort((a, b) => Number(b.revenue) - Number(a.revenue));
  if (!hits.length) return `최근 ${days}일 미국 세 지표 동반 성장 기업 없음 (전체 ${rows.length}건)`;
  return [
    `최근 ${days}일 미국 제출 ${rows.length}건 중 세 지표 모두 증가 ${hits.length}곳 (백만$, 매출 큰 순 최대 50곳)`,
    ...hits.slice(0, 50).map((e) => `- ${e.filed} ${e.name}(${e.ticker}) ${e.period}: 매출 ${n(e.revenue, 0)}(${n(e.revenue_yoy)}%), 영업이익 ${n(e.op, 0)}(${e.op_turn ?? `${n(e.op_yoy)}%`}), 순이익 ${n(e.ni, 0)}(${e.ni_turn ?? `${n(e.ni_yoy)}%`})`),
  ].join("\n");
}

async function disclosures(scope: "signal" | "watchlist", days: number, category: string) {
  if (scope === "watchlist") {
    const [rows, items] = await Promise.all([
      select<Disclosure>("disclosures", `select=ticker,date,title&date=gte.${daysAgo(days)}&order=date.desc&limit=200`),
      select<{ ticker: string; name: string }>("watchlist", "select=ticker,name"),
    ]);
    const name = new Map(items.map((i) => [i.ticker, i.name]));
    return rows.length ? rows.map((d) => `- ${d.date} ${name.get(d.ticker) ?? d.ticker}: ${d.title}`).join("\n") : `최근 ${days}일 관심종목 공시 없음`;
  }
  const cat = category ? `&category=ilike.${like(category)}` : "";
  const rows = await select<SignalDisclosure>("signal_disclosures", `select=date,corp_name,stock_code,category,title,note&date=gte.${daysAgo(days)}${cat}&order=date.desc&limit=150`);
  return rows.length ? rows.map((s) => `- ${s.date} ${s.corp_name}(${s.stock_code ?? "-"}) [${s.category}] ${s.title}${s.note ? ` (${s.note})` : ""}`).join("\n") : `최근 ${days}일 시그널 공시 없음`;
}

async function searchNews(q: string, days: number) {
  const since = daysAgo(days);
  const clipQ = q ? `&or=(title.ilike.${like(q)},title_ko.ilike.${like(q)},what.ilike.${like(q)},industry.ilike.${like(q)})` : "";
  const callQ = q ? `&or=(company.ilike.${like(q)},title.ilike.${like(q)},title_ko.ilike.${like(q)})` : "";
  const memoQ = q ? `&or=(title.ilike.${like(q)},note.ilike.${like(q)})` : "";
  const [clips, calls, memos] = await Promise.all([
    select<{ published_at: string | null; industry: string | null; title: string; title_ko: string | null; what: string | null; source: string | null; url: string }>(
      "news_clips",
      `select=published_at,industry,title,title_ko,what,source,url&selected=is.true&collected_at=gte.${since}${clipQ}&order=published_at.desc.nullslast&limit=30`,
    ).catch(() => []),
    select<{ published_at: string | null; company: string | null; kind: string | null; title: string; title_ko: string | null; points: string[] | null; url: string }>(
      "call_notes",
      `select=published_at,company,kind,title,title_ko,points,url&selected=is.true&published_at=gte.${since}${callQ}&order=published_at.desc&limit=12`,
    ).catch(() => []),
    select<{ updated_at: string; title: string; note: string }>("news_notes", `select=updated_at,title,note&updated_at=gte.${since}${memoQ}&order=updated_at.desc&limit=15`).catch(() => []),
  ]);
  const out: string[] = [];
  if (clips.length) out.push(`## 산업 클리핑 ${clips.length}건`, ...clips.map((c) => `- ${(c.published_at ?? "").slice(0, 10)} [${c.industry ?? ""}] ${c.title_ko ?? c.title}${c.what ? ` — ${c.what}` : ""} (${c.source ?? ""}) ${c.url}`));
  if (calls.length) out.push(`## 컨콜·IR 후기 ${calls.length}건`, ...calls.map((c) => `- ${(c.published_at ?? "").slice(0, 10)} ${c.company ?? ""} ${c.kind ?? ""}: ${(c.points ?? []).slice(0, 5).join(" / ") || c.title_ko || c.title} ${c.url}`));
  if (memos.length) out.push(`## 내 뉴스 메모 ${memos.length}건`, ...memos.map((m) => `- ${m.updated_at.slice(0, 10)} ${m.title}: ${m.note.slice(0, 400)}`));
  return out.length ? out.join("\n") : `최근 ${days}일${q ? ` "${q}"` : ""} 관련 기사·후기·메모 없음`;
}

async function reports(q: string, days: number) {
  const filter = q ? `&or=(title.ilike.${like(q)},summary.ilike.${like(q)})` : "";
  const rows = await select<{ report_date: string; title: string | null; summary: string }>(
    "reports",
    `select=report_date,title,summary&report_date=gte.${daysAgo(days)}${filter}&order=report_date.desc&limit=${q ? 5 : 8}`,
  );
  if (!rows.length) return `최근 ${days}일${q ? ` "${q}"` : ""} 리포트 요약 없음`;
  return rows.map((r) => `### ${r.report_date} ${r.title ?? ""}\n${q ? excerpt(r.summary, q, 2500) : r.summary.replace(/```chart[\s\S]*?```/g, "").slice(0, 1500)}`).join("\n\n");
}

async function weeklyNotes(count: number) {
  let rows: WeeklyNote[];
  try {
    rows = await select<WeeklyNote>("weekly_notes", `select=*&order=week_start.desc&limit=${count}`);
  } catch (e) {
    if (isTableMissing(e)) return "주간 노트 테이블이 아직 없음";
    throw e;
  }
  if (!rows.length) return "아직 쓴 주간 노트 없음";
  return rows
    .map((r) => {
      const final = r.review?.final;
      return `${noteText(r, {})}${final ? `\n\n### 이 노트에 대한 AI 최종 리뷰 (요약용 발췌)\n${final.slice(0, 2500)}` : ""}`;
    })
    .join("\n\n---\n\n");
}

async function calendar(days: number) {
  const { rows, missing } = await getCalendarEvents(kstToday(), daysAgo(-days));
  if (missing) return "일정 테이블이 아직 없음";
  return rows.length ? rows.map((e) => `- ${e.date}${e.time_kst ? ` ${e.time_kst}` : ""} [${e.category}] ${e.title}${e.tentative ? " (예상)" : ""}${e.note ? ` — ${e.note}` : ""}`).join("\n") : "해당 기간 일정 없음";
}
