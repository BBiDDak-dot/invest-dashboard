import { num } from "@/lib/format";
import type { MacroRow } from "@/lib/queries";
import { BarChart } from "./BarChart";
import { Empty } from "./Card";
import { LineChart } from "./LineChart";

// 4색 팔레트 뒤로 이어 쓰는 색 (기타는 회색)
const COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "#c99a06", "#d9467f", "#0e9f9f"];
const OTHER = "#9ca3af";

const find = (rows: MacroRow[], id: string) => rows.find((r) => r.series_id === id);

// 같은 날짜 축으로 맞춤
function align(rows: MacroRow[]) {
  const labels = [...new Set(rows.flatMap((r) => r.history.map((h) => h.date)))].sort();
  return {
    labels,
    values: rows.map((r) => {
      const m = new Map(r.history.map((h) => [h.date, h.value]));
      return labels.map((d) => m.get(d) ?? null);
    }),
  };
}

// 몇 칸 전 값 대비 변화율
function change(row: MacroRow | undefined, back: number) {
  const h = row?.history ?? [];
  const last = h.at(-1)?.value;
  const prev = h.at(-1 - back)?.value;
  return last != null && prev ? (last / prev - 1) * 100 : null;
}

function Pct({ v, label }: { v: number | null; label: string }) {
  if (v == null) return null;
  return (
    <span className="ml-2 text-xs font-normal text-zinc-500">
      {label} <span className={v >= 0 ? "text-[var(--series-3)]" : "text-[var(--series-2)]"}>{v >= 0 ? "+" : ""}{num(v, 1)}%</span>
    </span>
  );
}

function Box({ title, date, children, wide }: { title: string; date?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 rounded-md border border-zinc-200 p-3 dark:border-zinc-800 ${wide ? "md:col-span-2" : ""}`}>
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-zinc-500">{date}</div>
      </div>
      {children}
    </div>
  );
}

const quarterLabel = (d: string) => `'${d.slice(2, 4)}.${Math.ceil(Number(d.slice(5, 7)) / 3)}Q`;

export function OpenRouterCards({ rows }: { rows: MacroRow[] }) {
  const tokens = find(rows, "AI:OR_TOKENS");
  if (!tokens) {
    return (
      <Empty>
        OpenRouter 데이터 없음. openrouter.ai에서 무료 API 키를 만든 뒤 GitHub Secrets에 OPENROUTER_API_KEY로 넣으면 다음 수집부터 표시됨.
      </Empty>
    );
  }
  const shares = rows
    .filter((r) => r.series_id.startsWith("AI:OR_SHARE:"))
    .sort((a, b) => (a.series_id.endsWith(":other") ? 1 : b.series_id.endsWith(":other") ? -1 : (b.history.at(-1)?.value ?? 0) - (a.history.at(-1)?.value ?? 0)));
  const { labels, values } = align(shares);
  const last = tokens.history.at(-1);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Box title="최근 7일 토큰 사용량 (조 토큰, 매일 갱신)" date={last && `${last.date}까지 7일`}>
        <div className="mb-2 text-xl font-semibold tabular-nums">
          {num(last?.value, 2)} <span className="text-xs font-normal text-zinc-500">조 토큰/7일</span>
          <Pct v={change(tokens, 7)} label="1주" />
          <Pct v={change(tokens, 28)} label="4주" />
          <Pct v={change(tokens, 364)} label="1년" />
        </div>
        <LineChart labels={tokens.history.map((h) => h.date)} series={[{ name: "7일 토큰", color: "var(--series-1)", values: tokens.history.map((h) => h.value) }]} height={240} decimals={2} />
      </Box>
      <Box title="개발사별 토큰 점유율 (%, 최근 7일)" date={labels.at(-1) && `${labels.at(-1)}까지 7일`}>
        <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {shares.map((s, i) => (
            <span key={s.series_id} className="tabular-nums">
              <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: s.series_id.endsWith(":other") ? OTHER : COLORS[i % COLORS.length] }} />
              {s.name} {num(s.history.at(-1)?.value, 1)}%
            </span>
          ))}
        </div>
        <LineChart
          labels={labels}
          series={shares.map((s, i) => ({ name: s.name, color: s.series_id.endsWith(":other") ? OTHER : COLORS[i % COLORS.length], values: values[i] }))}
          height={240}
          decimals={1}
        />
      </Box>
    </div>
  );
}

export function CapexCards({ rows }: { rows: MacroRow[] }) {
  const total = find(rows, "AI:CAPEX:TOTAL");
  const cos = rows.filter((r) => r.series_id.startsWith("AI:CAPEX:") && r.series_id !== "AI:CAPEX:TOTAL").sort((a, b) => (b.history.at(-1)?.value ?? 0) - (a.history.at(-1)?.value ?? 0));
  if (!total) return <Empty>수집된 CAPEX 데이터 없음.</Empty>;
  const { labels, values } = align(cos);
  const last = total.history.at(-1);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Box title="빅테크 5사 분기 CAPEX 합계 (십억$)" date={last && quarterLabel(last.date)}>
        <div className="mb-2 text-xl font-semibold tabular-nums">
          {num(last?.value, 1)} <span className="text-xs font-normal text-zinc-500">십억$</span>
          <Pct v={change(total, 4)} label="YoY" />
        </div>
        <BarChart labels={total.history.map((h) => quarterLabel(h.date))} values={total.history.map((h) => h.value)} name="CAPEX 합계" height={240} decimals={1} />
      </Box>
      <Box title="회사별 분기 CAPEX (십억$)" date={labels.at(-1) && quarterLabel(labels.at(-1)!)}>
        <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {cos.map((s, i) => (
            <span key={s.series_id} className="tabular-nums">
              <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />
              {s.name.replace(" CAPEX", "")} {num(s.history.at(-1)?.value, 1)}
              <Pct v={change(s, 4)} label="" />
            </span>
          ))}
        </div>
        <LineChart labels={labels.map(quarterLabel)} series={cos.map((s, i) => ({ name: s.name, color: COLORS[i % COLORS.length], values: values[i] }))} height={240} decimals={1} />
      </Box>
    </div>
  );
}

export function TsmcCard({ rows }: { rows: MacroRow[] }) {
  const rev = find(rows, "AI:TSMC_REV");
  const yoy = find(rows, "AI:TSMC_YOY");
  if (!rev) return <Empty>수집된 TSMC 월매출 없음.</Empty>;
  const last = rev.history.at(-1);
  const lastYoy = yoy?.history.at(-1)?.value ?? null;
  const ym = (d: string) => d.slice(0, 7);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Box title="TSMC 월매출 (십억 대만달러)" date={last && ym(last.date)}>
        <div className="mb-2 text-xl font-semibold tabular-nums">
          {num(last?.value, 1)} <span className="text-xs font-normal text-zinc-500">십억 NT$</span>
          <Pct v={lastYoy} label="YoY" />
        </div>
        <BarChart labels={rev.history.map((h) => ym(h.date))} values={rev.history.map((h) => h.value)} name="월매출" height={220} decimals={1} />
      </Box>
      {yoy && (
        <Box title="TSMC 월매출 전년 대비 (%)" date={yoy.history.at(-1) && ym(yoy.history.at(-1)!.date)}>
          <div className="mb-2 text-xl font-semibold tabular-nums">{num(lastYoy, 1)}%</div>
          <BarChart labels={yoy.history.map((h) => ym(h.date))} values={yoy.history.map((h) => h.value)} name="YoY" height={220} decimals={1} posColor="var(--series-3)" />
        </Box>
      )}
    </div>
  );
}

// 개발사별 점유율 선 그래프 (기타는 회색, 마지막 값 큰 순)
function ShareBox({ rows, prefix, title }: { rows: MacroRow[]; prefix: string; title: string }) {
  const shares = rows
    .filter((r) => r.series_id.startsWith(prefix))
    .sort((a, b) => (a.series_id.endsWith(":other") ? 1 : b.series_id.endsWith(":other") ? -1 : (b.history.at(-1)?.value ?? 0) - (a.history.at(-1)?.value ?? 0)));
  if (!shares.length) return null;
  const { labels, values } = align(shares);
  const color = (s: MacroRow, i: number) => (s.series_id.endsWith(":other") ? OTHER : COLORS[i % COLORS.length]);
  return (
    <Box title={title} date={labels.at(-1) && `${labels.at(-1)}까지 1주`}>
      <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {shares.map((s, i) => (
          <span key={s.series_id} className="tabular-nums">
            <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: color(s, i) }} />
            {s.name} {num(s.history.at(-1)?.value, 1)}%
          </span>
        ))}
      </div>
      <LineChart labels={labels} series={shares.map((s, i) => ({ name: s.name, color: color(s, i), values: values[i] }))} height={240} decimals={1} domain={[0, 100]} />
    </Box>
  );
}

// 단일 시계열: 큰 숫자 + 변화 + 선 그래프
function SingleBox({ row, title, unit, decimals, back, dateFmt, prefix = "" }: {
  row?: MacroRow; title: string; unit: string; decimals: number; back: [number, string][]; dateFmt: (d: string) => string; prefix?: string;
}) {
  if (!row) return null;
  const last = row.history.at(-1);
  return (
    <Box title={title} date={last && dateFmt(last.date)}>
      <div className="mb-2 text-xl font-semibold tabular-nums">
        {prefix}{num(last?.value, decimals)} <span className="text-xs font-normal text-zinc-500">{unit}</span>
        {back.map(([n, l]) => <Pct key={l} v={change(row, n)} label={l} />)}
      </div>
      <LineChart labels={row.history.map((h) => h.date)} series={[{ name: row.name, color: "var(--series-1)", values: row.history.map((h) => h.value) }]} height={220} decimals={decimals} />
    </Box>
  );
}

const ym = (d: string) => d.slice(0, 7);
const wk = (d: string) => `${d}까지 1주`;

// 차이(%p)
function pp(row: MacroRow | undefined, back: number) {
  const h = row?.history ?? [];
  const a = h.at(-1)?.value;
  const b = h.at(-1 - back)?.value;
  return a != null && b != null ? a - b : null;
}

export function RampCards({ rows }: { rows: MacroRow[] }) {
  const adopt = find(rows, "AI:RAMP_ADOPT");
  if (!adopt) return <Empty>Ramp AI Index 데이터 없음. 다음 수집(AI 지표) 때 채워짐.</Empty>;
  const vendors = ["AI:RAMP_ADOPT:anthropic", "AI:RAMP_ADOPT:openai", "AI:RAMP_ADOPT:xai"].map((id) => find(rows, id)).filter((r): r is MacroRow => !!r);
  const adoptRows = [adopt, ...vendors];
  const { labels, values } = align(adoptRows);
  const prices = ["AI:RAMP_PRICE:blend", "AI:RAMP_PRICE:openai", "AI:RAMP_PRICE:anthropic"].map((id) => find(rows, id)).filter((r): r is MacroRow => !!r);
  const pa = align(prices);
  const d1 = pp(adopt, 1);
  const d12 = pp(adopt, 12);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Box title="AI 유료 도입 기업 비율 (%)" date={ym(adopt.history.at(-1)!.date)}>
        <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {adoptRows.map((s, i) => (
            <span key={s.series_id} className="tabular-nums">
              <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: COLORS[i] }} />
              {i === 0 ? "전체" : s.name} {num(s.history.at(-1)?.value, 1)}%
            </span>
          ))}
          {d1 != null && <span className="text-zinc-500">전체 전월 대비 {d1 >= 0 ? "+" : ""}{num(d1, 1)}%p · 1년 {d12 != null && (d12 >= 0 ? "+" : "")}{num(d12, 1)}%p</span>}
        </div>
        <LineChart labels={labels.map(ym)} series={adoptRows.map((s, i) => ({ name: i === 0 ? "전체" : s.name, color: COLORS[i], values: values[i] }))} height={240} decimals={1} />
      </Box>
      <SingleBox row={find(rows, "AI:RAMP_SPEND_SHARE")} title="AI 지출 비중: 급여 제외 기업 지출 중 (%)" unit="%" decimals={2} back={[]} dateFmt={ym} />
      <SingleBox row={find(rows, "AI:RAMP_PEPM:MEDIAN")} title="직원 1인당 월 AI 지출: 중앙값 기업 ($)" unit="$/인·월" decimals={2} back={[[12, "1년"]]} dateFmt={ym} prefix="$" />
      <SingleBox row={find(rows, "AI:RAMP_PEPM:TOP10")} title="직원 1인당 월 AI 지출: 상위 10% 기업 ($)" unit="$/인·월" decimals={0} back={[[12, "1년"]]} dateFmt={ym} prefix="$" />
      <SingleBox row={find(rows, "AI:RAMP_TSPEND")} title="기업 API 토큰 지출 지수" unit="(상대값)" decimals={1} back={[[4, "4주"], [52, "1년"]]} dateFmt={wk} />
      <SingleBox row={find(rows, "AI:RAMP_TVOL")} title="기업 API 토큰 사용량 지수" unit="(상대값)" decimals={1} back={[[4, "4주"], [52, "1년"]]} dateFmt={wk} />
      <ShareBox rows={rows} prefix="AI:RAMP_TSPEND_SHARE:" title="개발사별 토큰 지출 점유율 (%)" />
      <ShareBox rows={rows} prefix="AI:RAMP_TVOL_SHARE:" title="개발사별 토큰 사용량 점유율 (%)" />
      {prices.length > 0 && (
        <Box title="100만 토큰당 평균 단가 ($)" date={pa.labels.at(-1) && wk(pa.labels.at(-1)!)} wide>
          <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {prices.map((s, i) => (
              <span key={s.series_id} className="tabular-nums">
                <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: COLORS[i] }} />
                {s.name} ${num(s.history.at(-1)?.value, 2)}
              </span>
            ))}
          </div>
          <LineChart labels={pa.labels} series={prices.map((s, i) => ({ name: s.name, color: COLORS[i], values: pa.values[i] }))} height={220} decimals={2} />
        </Box>
      )}
    </div>
  );
}
