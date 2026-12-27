import {
  count,
  inList,
  select,
  selectAll,
  type CalendarEvent,
  type CallNote,
  type Disclosure,
  type EarningsReport,
  type EarningsRow,
  type UsEarningsRow,
  type Financial,
  type MacroObservation,
  type MacroSeries,
  type MarketFlow,
  type NewsClip,
  type NewsNote,
  type Price,
  type Report,
  type StockFlow,
  type SignalDisclosure,
  type WatchItem,
} from "./db";

import { liveFx, liveQuotes } from "./live";
import { DEFAULT_FEE_RATES, type CashFlow, type FeeRates, type Snapshot, type Trade } from "./trades";

const FX_SERIES = "YF:KRW=X"; // 원/달러 환율 (관심종목 화면 상단에도 표시)

export const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

export type Ratios = { debtRatio: number | null; reserveRatio: number | null };
// debtRatio·reserveRatio는 직접 입력값 우선, auto*는 재무제표 계산값
export type WatchRow = WatchItem & { latest?: Price; history: number[]; upside: number | null } & Ratios & {
  autoDebtRatio: number | null;
  autoReserveRatio: number | null;
};

// 최신 분기 재무상태표로 부채비율·유보율 계산
export function ratios(fin: Financial[]): Ratios {
  const bs = [...fin].reverse().find((f) => f.total_equity);
  if (!bs?.total_equity) return { debtRatio: null, reserveRatio: null };
  return {
    debtRatio: bs.total_liabilities != null ? (bs.total_liabilities / bs.total_equity) * 100 : null,
    reserveRatio: bs.capital_stock ? ((bs.total_equity - bs.capital_stock) / bs.capital_stock) * 100 : null,
  };
}

export async function getWatchItems(): Promise<WatchItem[]> {
  return select<WatchItem>("watchlist", "select=*&order=sort_order,group_name.nullslast,market,ticker");
}

export async function getWatchlist(): Promise<WatchRow[]> {
  const [items, latest, fins] = await Promise.all([
    getWatchItems(),
    select<Price>("latest_prices", "select=ticker,date,close,change_pct"),
    select<Financial>("financials_quarterly", `select=*&period_end=gte.${daysAgo(800)}&order=period_end`),
  ]);
  // 현재가(장중 실시간)가 있으면 수집기가 저장한 마지막 종가보다 우선
  const live = await liveQuotes(items);
  const byTicker = new Map(latest.map((p) => [p.ticker, p]));
  for (const [t, p] of live) if (!byTicker.get(t) || byTicker.get(t)!.date <= p.date) byTicker.set(t, p);
  // 종목별로 따로 조회 (PostgREST 기본 최대 1000행 제한 때문)
  const histories = await Promise.all(items.map((i) => getPrices(i.ticker, 365)));
  return items.map((i, n) => {
    const p = byTicker.get(i.ticker);
    const auto = ratios(fins.filter((f) => f.ticker === i.ticker));
    return {
      ...i,
      latest: p,
      // 오늘 현재가가 아직 저장 전이면 차트 끝에 붙임
      history: [...histories[n].map((h) => h.close), ...(p && histories[n].length && histories[n].at(-1)!.date < p.date ? [p.close] : [])],
      upside: p && i.target_price ? (i.target_price / p.close - 1) * 100 : null,
      debtRatio: i.debt_ratio ?? auto.debtRatio,
      reserveRatio: i.reserve_ratio ?? auto.reserveRatio,
      autoDebtRatio: auto.debtRatio,
      autoReserveRatio: auto.reserveRatio,
    };
  });
}

export async function getWatchItem(ticker: string): Promise<WatchItem | undefined> {
  return (await select<WatchItem>("watchlist", `select=*&ticker=eq.${encodeURIComponent(ticker)}`))[0];
}

export async function getPrices(ticker: string, days: number): Promise<Price[]> {
  return select<Price>(
    "prices",
    `select=ticker,date,close,change_pct&ticker=eq.${encodeURIComponent(ticker)}&date=gte.${daysAgo(days)}&order=date`,
  );
}

export async function getFinancials(tickers: string[]): Promise<Financial[]> {
  if (tickers.length === 0) return [];
  return select<Financial>("financials_quarterly", `select=*&ticker=${inList(tickers)}&order=period_end`);
}

export async function getFx(): Promise<MacroObservation | undefined> {
  const [saved, live] = await Promise.all([
    select<MacroObservation>("macro_observations", `select=*&series_id=eq.${encodeURIComponent(FX_SERIES)}&order=date.desc&limit=1`),
    liveFx(),
  ]);
  if (live && (!saved[0] || saved[0].date <= live.date)) return { series_id: FX_SERIES, date: live.date, value: live.close } as MacroObservation;
  return saved[0];
}

// expected: 발표 전 시장 예상치(CPI·Core CPI만, CONS:{FRED id}). 차트에 점선으로 겹침
// forecast: 미래 전망(FCST:{FRED id}, 클리블랜드 연은 나우캐스트+SPF). 실제 마지막 값 뒤로 점선
export type MacroRow = MacroSeries & { history: MacroObservation[]; expected?: MacroObservation[]; forecast?: MacroObservation[] };

// 화면 표시 순서 (없는 지표는 뒤로)
const MACRO_ORDER = [
  "YF:^TNX",
  "FRED:DGS2",
  "FRED:DFEDTARU",
  "FRED:T10YIE",
  "FRED:CPIAUCSL",
  "FRED:CPILFESL",
  "ISM:MANUFACTURING_PMI",
  // 고용: 실업률 | 비농업 고용 증감, 신규 실업수당 청구
  "FRED:UNRATE",
  "FRED:PAYEMS",
  "FRED:ICSA",
  FX_SERIES,
  "YF:CL=F",
  "YF:BZ=F",
  "YF:RB=F",
  "YF:HO=F",
  "FRED:DJFUELUSGULF",
  // 해운 운임: 벌크 | 컨테이너, 원유선 | 제품선 순서로 나란히
  "SHIP:BDI",
  "SHIP:BCI",
  "SHIP:SCFI",
  "SHIP:CCFI",
  // 한국발 컨테이너(KCCI): 종합 | 미주 서안, 북유럽 | 동남아
  "SHIP:KCCI",
  "SHIP:KCCI_USW",
  "SHIP:KCCI_NEU",
  "SHIP:KCCI_SEA",
  "SHIP:BDTI",
  "SHIP:BCTI",
  // 항공 운임: Freightos 주간 | BLS 월간
  "SHIP:FAX",
  "SHIP:AIR_ASIA_US",
  // 호르무즈(EIA 분기): 원유 | 제품, LNG | 세계 석유 공급량
  "HORMUZ:EIA_CRUDE",
  "HORMUZ:EIA_PRODUCTS",
  "HORMUZ:EIA_LNG",
  "HORMUZ:EIA_WORLD",
  "CNN:FEAR_GREED",
  "FG:NASDAQ",
  "FG:KOSPI",
  "FG:KOSDAQ",
  "KOFIA:CREDIT_KOSPI",
  "KOFIA:CREDIT_KOSDAQ",
  "MDD:SPX",
  "MDD:NASDAQ",
  "MDD:KOSPI",
  "MDD:KOSDAQ",
  // 버핏지수(시총/GDP) 미국 | 한국을 맨 위에
  "VAL:BUFFETT_US",
  "VAL:BUFFETT_KR",
  // 지수마다 Fwd·Trailing을 나란히 (2열이라 한 줄에 Fwd | Trailing)
  "VAL:KOSPI_FPER",
  "VAL:KOSPI_TPER",
  "VAL:KOSPI_FPBR",
  "VAL:KOSPI_TPBR",
  "VAL:KOSDAQ_FPER",
  "VAL:KOSDAQ_TPER",
  "VAL:KOSDAQ_FPBR",
  "VAL:KOSDAQ_TPBR",
  "VAL:SPX_FPER",
  "VAL:SPX_TPER",
  "VAL:NDX_FPER",
  "VAL:NDX_TPER",
  "VAL:SPX_TPBR",
];

// 지표 탭은 매크로(경제 지표·지수 밸류에이션) / 에너지(유가·석유제품·선물 곡선) / 심리(공포탐욕·MDD)
// 심리 지표 (공포탐욕지수)
export const isSentiment = (id: string) => /^(CNN|FG):/.test(id);
// 신용융자 잔고. 개인 레버리지 자금 흐름이라 수급 탭에서 보여줌
export const isCredit = (id: string) => id.startsWith("KOFIA:");
// 4대 지수 고점 대비 하락률. 심리 탭에서 한 차트로 겹쳐 보여줌
export const isMdd = (id: string) => id.startsWith("MDD:");
// 지수 밸류에이션 (12M Fwd·Trailing PER·PBR). 매크로 탭에서 따로 묶어 보여줌
export const isValuation = (id: string) => id.startsWith("VAL:");
// 에너지: 원유·석유제품 가격
const OIL_SERIES = ["YF:CL=F", "YF:BZ=F", "YF:RB=F", "YF:HO=F", "FRED:DJFUELUSGULF"];
export const isOil = (id: string) => OIL_SERIES.includes(id);
// 유가 선물 곡선(콘탱고·백워데이션). 에너지 탭에서 따로 보여줌
export const isCurve = (id: string) => id.startsWith("CURVE:");
// 해운 운임 지수(BDI·SCFI 등). 에너지 탭에서 따로 보여줌
export const isShip = (id: string) => id.startsWith("SHIP:");
// 항공 운임(SHIP: 접두어를 같이 씀). 에너지 탭에선 해운과 다른 카드로
export const isAirFreight = (id: string) => id === "SHIP:FAX" || id === "SHIP:AIR_ASIA_US";
// 호르무즈 해협 통과량·세계 석유 공급(EIA STEO). 에너지 탭에서 따로 보여줌
export const isHormuz = (id: string) => id.startsWith("HORMUZ:");
// 나머지는 매크로 경제 지표
// AI 사이클 지표(OpenRouter 토큰·빅테크 CAPEX·TSMC 월매출). AI 탭에서 따로 보여줌
export const isAi = (id: string) => id.startsWith("AI:");
// 품목별 수출(관세청). 수출 데이터 탭에서 따로 보여줌
export const isExport = (id: string) => /^EXPP?:/.test(id);
export const isEconomic = (id: string) => !isAi(id) && !isExport(id) && !isSentiment(id) && !isCredit(id) && !isMdd(id) && !isValuation(id) && !isOil(id) && !isCurve(id) && !isShip(id) && !isHormuz(id);
export const isFearGreed = (id: string) => /^(CNN|FG):/.test(id);

// 장기 평균과 비교해야 의미 있는 지표는 20년치 (3년 이전은 주별로 저장돼 있음)
const LONG_SERIES = new Set(["VAL:BUFFETT_US", "VAL:BUFFETT_KR"]);

export async function getMacro(days = 365 * 3): Promise<MacroRow[]> {
  const series = await select<MacroSeries>("macro_series", "select=*&series_id=not.like.AI:*&series_id=not.like.EXP:*&series_id=not.like.EXPP:*&" + GAS_FILTER);
  const rank = (id: string) => (MACRO_ORDER.indexOf(id) + 1 || 99);
  series.sort((a, b) => rank(a.series_id) - rank(b.series_id));
  return Promise.all(
    series.map(async (s) => {
      const history = await selectAll<MacroObservation>(
        "macro_observations",
        `select=series_id,date,value&series_id=eq.${encodeURIComponent(s.series_id)}&date=gte.${daysAgo(LONG_SERIES.has(s.series_id) ? 365 * 20 + 7 : days)}&order=date`,
      );
      return { ...s, history };
    }),
  ).then(attachExpected);
}

// CONS:·FCST: 시리즈(예상치·전망)는 따로 카드로 그리지 않고 실제 지표(FRED:CPIAUCSL 등)에 붙임
function attachExpected(rows: MacroRow[]): MacroRow[] {
  const pick = (prefix: string) => new Map(rows.filter((r) => r.series_id.startsWith(prefix)).map((r) => [r.series_id.slice(prefix.length), r.history]));
  const cons = pick("CONS:");
  const fcst = pick("FCST:");
  return rows
    .filter((r) => !/^(CONS|FCST):/.test(r.series_id))
    .map((r) => {
      const id = r.series_id.replace(/^FRED:/, "");
      const expected = cons.get(id);
      const forecast = fcst.get(id);
      return expected || forecast ? { ...r, expected, forecast } : r;
    });
}

// 4대 지수 MDD는 장기(20년)로 봄. 3년 이전은 주별 값만 저장돼 있음
// AI 지표는 시작 시점이 제각각(OpenRouter 2025~, CAPEX 2020~)이라 전체 이력을 받음
export async function getAi(): Promise<MacroRow[]> {
  const series = await select<MacroSeries>("macro_series", "select=*&series_id=like.AI:*");
  return Promise.all(
    series.map(async (s) => ({
      ...s,
      history: await selectAll<MacroObservation>(
        "macro_observations",
        `select=series_id,date,value&series_id=eq.${encodeURIComponent(s.series_id)}&order=date`,
      ),
    })),
  );
}

// 에너지 탭 천연가스·리그·셰일(EIA): 2015년부터 전체 이력(재고 5년 평균·셰일 장기 추세용)을 따로 받음
const GAS_PREFIXES = ["NG:", "RIG:", "SHALE:", "FCST:SHALE:"];
const GAS_FILTER = GAS_PREFIXES.map((p) => `series_id=not.like.${p}*`).join("&");
export async function getGas(): Promise<MacroRow[]> {
  const or = `or=(${GAS_PREFIXES.map((p) => `series_id.like.${p}*`).join(",")})`;
  const [series, obs] = await Promise.all([
    select<MacroSeries>("macro_series", `select=*&${or}`),
    selectAll<MacroObservation>("macro_observations", `select=series_id,date,value&${or}&order=series_id,date`),
  ]);
  const by = new Map<string, MacroObservation[]>();
  for (const o of obs) by.set(o.series_id, [...(by.get(o.series_id) ?? []), o]);
  return attachExpected(series.map((s) => ({ ...s, history: by.get(s.series_id) ?? [] })));
}

// 품목별 월간 수출: 전체 이력(2019~)을 한 번에 받음
export async function getExports(): Promise<MacroRow[]> {
  const [series, obs] = await Promise.all([
    select<MacroSeries>("macro_series", "select=*&series_id=like.EXP:*"),
    selectAll<MacroObservation>("macro_observations", "select=series_id,date,value&series_id=like.EXP:*&order=date"),
  ]);
  const by = new Map<string, MacroObservation[]>();
  for (const o of obs) by.set(o.series_id, [...(by.get(o.series_id) ?? []), o]);
  return series.map((s) => ({ ...s, history: by.get(s.series_id) ?? [] }));
}

// 수출 10일 단위 잠정치(누계, 백만$). 전년 동기 비교용으로 전체(2023~)를 받음
export async function getExportPrelim(): Promise<MacroRow[]> {
  const [series, obs] = await Promise.all([
    select<MacroSeries>("macro_series", "select=*&series_id=like.EXPP:*"),
    selectAll<MacroObservation>("macro_observations", "select=series_id,date,value&series_id=like.EXPP:*&order=date"),
  ]);
  const by = new Map<string, MacroObservation[]>();
  for (const o of obs) by.set(o.series_id, [...(by.get(o.series_id) ?? []), o]);
  return series.map((s) => ({ ...s, history: by.get(s.series_id) ?? [] }));
}

// 심리 탭: 공포탐욕 장기 이력 (최근 3년 일별, 그 전 주별로 저장됨)
export async function getSentiment(years = 20): Promise<MacroRow[]> {
  return getMacroLong("select=*&or=(series_id.like.CNN:*,series_id.like.FG:*)", years);
}

// 수급 탭: 신용융자 잔고 (최근 3년 일별, 그 전 주별)
export async function getCredit(years: number): Promise<MacroRow[]> {
  return getMacroLong("select=*&series_id=like.KOFIA:*", years);
}

async function getMacroLong(seriesQuery: string, years: number): Promise<MacroRow[]> {
  const series = (await select<MacroSeries>("macro_series", seriesQuery)).sort(
    (a, b) => (MACRO_ORDER.indexOf(a.series_id) + 1 || 99) - (MACRO_ORDER.indexOf(b.series_id) + 1 || 99),
  );
  return Promise.all(
    series.map(async (s) => ({
      ...s,
      history: await selectAll<MacroObservation>(
        "macro_observations",
        `select=series_id,date,value&series_id=eq.${encodeURIComponent(s.series_id)}&date=gte.${daysAgo(365 * years + 7)}&order=date`,
      ),
    })),
  );
}

// 기간을 자르고, 3년보다 긴 기간은 주별(주마다 마지막 값)로 맞춤.
// 차트 x축이 점 순서 기준이라 최근 3년 일별 + 그 전 주별이 섞이면 최근 구간이 넓게 늘어나 보임
export function sliceHistory(rows: MacroRow[], years: number): MacroRow[] {
  const from = daysAgo(Math.round(365 * years));
  const isoWeek = (d: string) => {
    const t = new Date(d + "T00:00:00Z");
    const day = (t.getUTCDay() + 6) % 7;
    t.setUTCDate(t.getUTCDate() - day);
    return t.toISOString().slice(0, 10);
  };
  return rows.map((r) => {
    const h = r.history.filter((o) => o.date >= from);
    if (years <= 3) return { ...r, history: h };
    return { ...r, history: h.filter((o, i) => i === h.length - 1 || isoWeek(h[i + 1].date) !== isoWeek(o.date)) };
  });
}

export async function getMdd(years = 20): Promise<MacroRow[]> {
  const series = (await select<MacroSeries>("macro_series", "select=*&series_id=like.MDD:*")).sort(
    (a, b) => (MACRO_ORDER.indexOf(a.series_id) + 1 || 99) - (MACRO_ORDER.indexOf(b.series_id) + 1 || 99),
  );
  return Promise.all(
    series.map(async (s) => ({
      ...s,
      history: await selectAll<MacroObservation>(
        "macro_observations",
        `select=series_id,date,value&series_id=eq.${encodeURIComponent(s.series_id)}&date=gte.${daysAgo(365 * years + 7)}&order=date`,
      ),
    })),
  );
}

export async function getDisclosures(limit = 20, ticker?: string): Promise<Disclosure[]> {
  const filter = ticker ? `&ticker=eq.${encodeURIComponent(ticker)}` : "";
  return select<Disclosure>("disclosures", `select=*${filter}&order=date.desc&limit=${limit}`);
}

export async function getDisclosuresSince(days: number): Promise<Disclosure[]> {
  return select<Disclosure>("disclosures", `select=*&date=gte.${daysAgo(days)}&order=date.desc,id.desc&limit=500`);
}

export async function getSignalDisclosures(days: number, category?: string): Promise<SignalDisclosure[]> {
  const cat = category ? `&category=eq.${encodeURIComponent(category)}` : "";
  return selectAll<SignalDisclosure>("signal_disclosures", `select=*&date=gte.${daysAgo(days)}${cat}&order=date.desc,id.desc`);
}

// 산업 클리핑: 선별된 기사만, 최근 n일
export async function getNewsClips(days: number): Promise<NewsClip[]> {
  return select<NewsClip>(
    "news_clips",
    `select=id,url,title,title_ko,summary,source,region,published_at,collected_at,category,industry,score,what,companies&selected=is.true&collected_at=gte.${daysAgo(days)}&order=published_at.desc.nullslast&limit=1000`,
  );
}

// 컨콜 후기 (선별된 글 전체, 시즌·회사별로 화면에서 묶음). 표가 아직 없으면 null
export async function getCallNotes(): Promise<CallNote[] | null> {
  try {
    return await selectAll<CallNote>(
      "call_notes",
      "select=id,url,title,title_ko,blog,source,lang,company,region,kind,season,published_at,score,points,tech&selected=is.true&order=published_at.desc",
    );
  } catch {
    return null;
  }
}

export async function getNewsNotes(): Promise<NewsNote[]> {
  return select<NewsNote>("news_notes", "select=*&order=updated_at.desc&limit=500");
}

// 기사 하나의 메모 (없으면 null)
export async function getNewsNote(id: string): Promise<NewsNote | null> {
  const [row] = await select<NewsNote>("news_notes", `select=*&id=eq.${encodeURIComponent(id)}`);
  return row ?? null;
}

export async function getFlows(market: MarketFlow["market"], days: number): Promise<MarketFlow[]> {
  return selectAll<MarketFlow>("market_flows", `select=*&market=eq.${market}&date=gte.${daysAgo(days)}&order=date`);
}

// 최근 n영업일 종목별 순매수 (영업일은 늘 수집 대상인 삼성전자 날짜로 셈)
export async function getStockFlows(days: number): Promise<{ from: string; to: string; rows: StockFlow[] } | null> {
  const dates = await select<{ date: string }>("stock_flows", `select=date&code=eq.005930&order=date.desc&limit=${days}`);
  if (dates.length === 0) return null;
  const from = dates.at(-1)!.date;
  const rows = await selectAll<StockFlow>("stock_flows", `select=code,date,name,market,foreigner,institution&date=gte.${from}&order=code,date`);
  return { from, to: dates[0].date, rows };
}

export async function getEarnings(days: number): Promise<EarningsRow[]> {
  return selectAll<EarningsRow>("earnings_screen", `select=*&date=gte.${daysAgo(days)}&order=date.desc,id.desc`);
}

export async function getUsEarnings(period: string): Promise<UsEarningsRow[]> {
  return selectAll<UsEarningsRow>("us_earnings", `select=*&period=eq.${period}&order=filed.desc.nullslast,revenue.desc`);
}

// 분기별 저장된 회사 수 (분기 칩 숫자)
export async function countUsEarnings(periods: string[], minRevenue: number): Promise<Map<string, number>> {
  const n = await Promise.all(periods.map((p) => count("us_earnings", `select=id&period=eq.${p}&revenue=gte.${minRevenue}`)));
  return new Map(periods.map((p, i) => [p, n[i]]));
}

// 실적 분석 리포트. 주소의 키: kr-DART 접수번호 / us-cik-분기
export const EARNINGS_KEY = /^(kr-\d{14}|us-\d{1,10}-\d{4}\.[1-4]Q)$/;

export async function getEarningsTarget(key: string): Promise<{ kr?: EarningsRow; us?: UsEarningsRow } | undefined> {
  if (!EARNINGS_KEY.test(key)) return undefined;
  const id = key.slice(3);
  if (key.startsWith("kr-")) {
    const r = (await select<EarningsRow>("earnings_screen", `select=*&id=eq.${id}`))[0];
    return r && { kr: r };
  }
  const r = (await select<UsEarningsRow>("us_earnings", `select=*&id=eq.${id}`))[0];
  return r && { us: r };
}

export async function getEarningsReport(key: string): Promise<EarningsReport | undefined> {
  if (!EARNINGS_KEY.test(key)) return undefined;
  return (await select<EarningsReport>("earnings_reports", `select=*&id=eq.${key}`))[0];
}

// 리포트가 이미 있는 종목 (목록에 표시). 테이블이 아직 없으면(014 SQL 전) 빈 목록
export async function getEarningsReportKeys(market: "KR" | "US"): Promise<Set<string>> {
  try {
    return new Set((await selectAll<{ id: string }>("earnings_reports", `select=id&market=eq.${market}`)).map((r) => r.id));
  } catch {
    return new Set();
  }
}

export async function getReports(limit = 60): Promise<Omit<Report, "summary">[]> {
  return select("reports", `select=id,created_at,report_date,file_names,title,model&order=created_at.desc&limit=${limit}`);
}

export async function getReport(id: string): Promise<Report | undefined> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return undefined;
  return (await select<Report>("reports", `select=*&id=eq.${id}`))[0];
}

// ---------- 포트폴리오 ----------

export type Holding = WatchRow & {
  evalKrw: number | null;
  costKrw: number | null;
  pnlKrw: number | null;
  returnPct: number | null;
  weight: number | null;
};
// rows: 관심종목 전체(보유 여부와 무관), holdings: 그중 수량이 있는 종목
export type Portfolio = { rows: WatchRow[]; holdings: Holding[]; cash: number; fx: MacroObservation | undefined; total: number };

// 매매 일지 (015_trades.sql 실행 전이면 빈 목록)
export async function getTrades(): Promise<Trade[]> {
  try {
    return await selectAll<Trade>("trades", "select=*&order=trade_date.desc,id.desc");
  } catch {
    return [];
  }
}

// 현금 입금·출금 (016_cash_flows.sql 실행 전이면 빈 목록)
export async function getCashFlows(): Promise<CashFlow[]> {
  try {
    return await selectAll<CashFlow>("cash_flows", "select=*&order=flow_date.desc,id.desc");
  } catch {
    return [];
  }
}

// 일반 계좌 순자산 일별 기록 (연도별 수익률용). 019 SQL 실행 전이면 빈 배열
export async function getSnapshots(): Promise<Snapshot[]> {
  try {
    return await selectAll<Snapshot>("portfolio_snapshots", "select=snap_date,net_worth&order=snap_date");
  } catch {
    return [];
  }
}

// 수수료율(%) 설정. 없으면 나무증권 기본값
export async function getFeeRates(): Promise<FeeRates> {
  try {
    const rows = await select<{ key: string; value: number }>("settings", "select=key,value&key=in.(fee_kr_pct,fee_us_pct)");
    const get = (k: string) => rows.find((r) => r.key === k)?.value;
    return { kr: Number(get("fee_kr_pct") ?? DEFAULT_FEE_RATES.kr), us: Number(get("fee_us_pct") ?? DEFAULT_FEE_RATES.us) };
  } catch {
    return DEFAULT_FEE_RATES;
  }
}

export async function getCash(): Promise<number> {
  try {
    const rows = await select<{ value: number }>("settings", "select=value&key=eq.cash_krw");
    return Number(rows[0]?.value ?? 0);
  } catch {
    return 0; // 003_portfolio.sql 실행 전
  }
}

// ---------- 퇴직연금 ----------
export type PensionKind = "etf" | "fund" | "deposit" | "cash";
export type PensionHolding = {
  id: number;
  account: string;
  kind: PensionKind;
  ticker: string | null;
  name: string;
  quantity: number | null;
  avg_price: number | null;
  principal: number | null;
  amount: number | null;
  safe: boolean;
  memo: string | null;
};
export type PensionRow = PensionHolding & { price: number | null; evalKrw: number | null; costKrw: number | null; pnl: number | null; returnPct: number | null };

// ETF는 현재가×수량, 나머지는 직접 입력한 평가금액. 원금은 ETF면 평단×수량
export async function getPension(): Promise<{ rows: PensionRow[]; ready: boolean }> {
  let items: PensionHolding[];
  try {
    items = await select<PensionHolding>("pension_holdings", "select=*&order=account,kind,id");
  } catch {
    return { rows: [], ready: false }; // 018_pension.sql 실행 전
  }
  const etfs = items.filter((h) => h.kind === "etf" && h.ticker);
  const quotes = await liveQuotes(etfs.map((h) => ({ ticker: h.ticker!, market: "KR" as const })));
  const rows = items.map((h) => {
    const n = (v: number | null) => (v == null ? null : Number(v));
    if (h.kind === "etf") {
      const price = h.ticker ? (quotes.get(h.ticker)?.close ?? null) : null;
      const q = n(h.quantity);
      const evalKrw = price != null && q != null ? price * q : n(h.amount);
      const costKrw = n(h.avg_price) != null && q != null ? n(h.avg_price)! * q : null;
      const pnl = evalKrw != null && costKrw != null ? evalKrw - costKrw : null;
      return { ...h, price, evalKrw, costKrw, pnl, returnPct: pnl != null && costKrw ? (pnl / costKrw) * 100 : null };
    }
    const evalKrw = n(h.amount);
    const costKrw = n(h.principal) ?? evalKrw;
    const pnl = evalKrw != null && costKrw != null ? evalKrw - costKrw : null;
    return { ...h, price: null, evalKrw, costKrw, pnl, returnPct: pnl != null && costKrw ? (pnl / costKrw) * 100 : null };
  });
  return { rows, ready: true };
}

export async function getPortfolio(): Promise<Portfolio> {
  const [rows, fx, cash] = await Promise.all([getWatchlist(), getFx(), getCash()]);
  const rate = fx?.value ?? null;
  const held = rows.filter((r) => (r.quantity ?? 0) > 0);
  const priced = held.map((r) => {
    const price = r.latest?.close;
    const toKrw = r.market === "US" ? rate : 1;
    const evalKrw = price != null && toKrw != null ? price * r.quantity! * toKrw : null;
    // 해외 매입금액도 현재 환율로 환산 (매입 당시 환율은 저장하지 않음)
    const costKrw = r.avg_price && toKrw != null ? r.avg_price * r.quantity! * toKrw : null;
    const pnlKrw = evalKrw != null && costKrw != null ? evalKrw - costKrw : null;
    const returnPct = price != null && r.avg_price ? (price / r.avg_price - 1) * 100 : null;
    return { ...r, evalKrw, costKrw, pnlKrw, returnPct };
  });
  const total = priced.reduce((s, h) => s + (h.evalKrw ?? 0), 0) + cash;
  const holdings = priced
    .map((h) => ({ ...h, weight: total && h.evalKrw != null ? (h.evalKrw / total) * 100 : null }))
    .sort((a, b) => (b.evalKrw ?? 0) - (a.evalKrw ?? 0));
  return { rows, holdings, cash, fx, total };
}

export async function getNewsClip(id: string): Promise<NewsClip | null> {
  const [row] = await select<NewsClip>("news_clips", `select=*&id=eq.${encodeURIComponent(id)}`);
  return row ?? null;
}

// 주요 일정 (from~to, KST 날짜). 테이블이 아직 없으면 missing=true
export async function getCalendarEvents(from: string, to: string): Promise<{ rows: CalendarEvent[]; missing: boolean }> {
  try {
    const rows = await select<CalendarEvent>(
      "calendar_events",
      `select=id,date,time_kst,category,title,note,url,tentative,source&date=gte.${from}&date=lte.${to}&order=date,time_kst.nullsfirst,title&limit=1000`,
    );
    return { rows, missing: false };
  } catch {
    return { rows: [], missing: true };
  }
}
