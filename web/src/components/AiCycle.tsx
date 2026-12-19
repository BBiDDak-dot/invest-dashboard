import { num } from "@/lib/format";
import type { MacroRow } from "@/lib/queries";
import { BarChart } from "./BarChart";
import { Empty } from "./Card";
import { LineChart } from "./LineChart";
import { StackedBarChart } from "./StackedBarChart";

// 4색 팔레트 뒤로 이어 쓰는 색 (기타는 회색)
export const COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "#c99a06", "#d9467f", "#0e9f9f"];
const OTHER = "#9ca3af";

export const find = (rows: MacroRow[], id: string) => rows.find((r) => r.series_id === id);

// 같은 날짜 축으로 맞춤
export function align(rows: MacroRow[]) {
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
export function change(row: MacroRow | undefined, back: number) {
  const h = row?.history ?? [];
  const last = h.at(-1)?.value;
  const prev = h.at(-1 - back)?.value;
  return last != null && prev ? (last / prev - 1) * 100 : null;
}

export function Pct({ v, label }: { v: number | null; label: string }) {
  if (v == null) return null;
  return (
    <span className="ml-2 text-xs font-normal text-zinc-500">
      {label} <span className={v >= 0 ? "text-[var(--series-3)]" : "text-[var(--series-2)]"}>{v >= 0 ? "+" : ""}{num(v, 1)}%</span>
    </span>
  );
}

export function Box({ title, date, children, wide }: { title: string; date?: string; children: React.ReactNode; wide?: boolean }) {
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

// 분기 순번(연×4+분기). 날짜는 분기 마지막 달 1일
const qIdx = (d: string) => Number(d.slice(0, 4)) * 4 + Math.ceil(Number(d.slice(5, 7)) / 3) - 1;

type Flow = { date: string; ocf: number; capex: number; fcf: number; ttmOcf: number | null; ttmCapex: number | null; ttmFcf: number | null };

// 같은 분기에 CAPEX·OCF가 모두 있는 분기만, 최근 4분기가 이어질 때만 TTM
function flows(capex?: MacroRow, ocf?: MacroRow): Flow[] {
  if (!capex || !ocf) return [];
  const c = new Map(capex.history.map((h) => [h.date, h.value]));
  const rows = ocf.history.filter((h) => c.has(h.date)).map((h) => ({ date: h.date, ocf: h.value, capex: c.get(h.date)! }));
  return rows.map((r, i) => {
    const w = rows.slice(Math.max(0, i - 3), i + 1);
    const ok = w.length === 4 && qIdx(w[3].date) - qIdx(w[0].date) === 3;
    const ttmOcf = ok ? w.reduce((a, x) => a + x.ocf, 0) : null;
    const ttmCapex = ok ? w.reduce((a, x) => a + x.capex, 0) : null;
    return { ...r, fcf: r.ocf - r.capex, ttmOcf, ttmCapex, ttmFcf: ttmOcf != null && ttmCapex != null ? ttmOcf - ttmCapex : null };
  });
}

const ratio = (f?: Flow) => (f?.ttmOcf && f.ttmCapex != null ? (f.ttmCapex / f.ttmOcf) * 100 : null);

function alignFlows(list: Flow[][], pick: (f: Flow) => number | null) {
  const labels = [...new Set(list.flatMap((l) => l.map((f) => f.date)))].sort();
  return {
    labels,
    values: list.map((l) => {
      const m = new Map(l.map((f) => [f.date, pick(f)]));
      return labels.map((d) => m.get(d) ?? null);
    }),
  };
}

export function CashFlowCards({ rows }: { rows: MacroRow[] }) {
  const total = flows(find(rows, "AI:CAPEX:TOTAL"), find(rows, "AI:OCF:TOTAL"));
  if (!total.length) return <Empty>수집된 영업현금흐름(OCF) 데이터 없음. 다음 전체 수집 때 채워짐.</Empty>;
  // CAPEX 카드와 같은 순서·색(최근 분기 CAPEX 큰 순)
  const cos = rows
    .filter((r) => r.series_id.startsWith("AI:CAPEX:") && r.series_id !== "AI:CAPEX:TOTAL")
    .sort((a, b) => (b.history.at(-1)?.value ?? 0) - (a.history.at(-1)?.value ?? 0))
    .map((r, i) => {
      const t = r.series_id.slice("AI:CAPEX:".length);
      return { ticker: t, name: r.name.replace(" CAPEX", ""), color: COLORS[i % COLORS.length], flows: flows(r, find(rows, `AI:OCF:${t}`)) };
    })
    .filter((c) => c.flows.length);
  const last = total.at(-1)!;
  const lastRatio = ratio(last);
  const yearAgo = total.find((f) => qIdx(f.date) === qIdx(last.date) - 4);
  const fcfYoy = yearAgo?.ttmFcf && last.ttmFcf != null ? (last.ttmFcf / yearAgo.ttmFcf - 1) * 100 : null;
  const ratioChart = alignFlows([...cos.map((c) => c.flows), total], ratio);
  const fcfChart = alignFlows(cos.map((c) => c.flows), (f) => f.ttmFcf);
  const tableRows = [...cos.map((c) => ({ name: c.name, color: c.color, f: c.flows.at(-1)! })), { name: "5사 합계", color: "", f: last }];
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Box title="5사 합계 영업현금흐름 vs CAPEX (분기, 십억$)" date={quarterLabel(last.date)}>
        <div className="mb-2 text-sm tabular-nums">
          <span className="text-zinc-500">OCF</span> <b>{num(last.ocf, 1)}</b>
          <span className="ml-3 text-zinc-500">CAPEX</span> <b>{num(last.capex, 1)}</b>
          <span className="ml-3 text-zinc-500">FCF</span> <b className={last.fcf >= 0 ? "" : "text-[var(--series-2)]"}>{num(last.fcf, 1)}</b>
        </div>
        <LineChart
          labels={total.map((f) => quarterLabel(f.date))}
          series={[
            { name: "영업현금흐름(OCF)", color: "var(--series-1)", values: total.map((f) => f.ocf) },
            { name: "CAPEX", color: "var(--series-2)", values: total.map((f) => f.capex) },
          ]}
          height={200}
          decimals={1}
        />
        <div className="mt-2 text-xs text-zinc-500">FCF(OCF − CAPEX)</div>
        <BarChart labels={total.map((f) => quarterLabel(f.date))} values={total.map((f) => f.fcf)} name="FCF" height={120} decimals={1} />
      </Box>
      <Box title="CAPEX ÷ 영업현금흐름 (최근 4분기 합, %)" date={quarterLabel(last.date)}>
        <div className="mb-2 text-xl font-semibold tabular-nums">
          {num(lastRatio, 0)}% <span className="text-xs font-normal text-zinc-500">5사 합계</span>
          {(() => {
            const prev = ratio(yearAgo);
            return lastRatio != null && prev != null ? (
              <span className="ml-2 text-xs font-normal text-zinc-500">1년 전 {num(prev, 0)}%</span>
            ) : null;
          })()}
        </div>
        <LineChart
          labels={ratioChart.labels.map(quarterLabel)}
          series={[
            ...cos.map((c, i) => ({ name: c.name, color: c.color, values: ratioChart.values[i] })),
            { name: "5사 합계", color: "#52525b", values: ratioChart.values[cos.length], dashed: true },
          ]}
          height={240}
          decimals={0}
        />
        <div className="mt-1 text-xs text-zinc-500">100%를 넘으면 영업으로 번 현금보다 설비에 더 씀(FCF 적자).</div>
      </Box>
      <Box title="회사별 FCF (최근 4분기 합, 십억$)" date={quarterLabel(last.date)}>
        <div className="mb-2 text-sm tabular-nums">
          5사 합계 <b>{num(last.ttmFcf, 1)}</b>
          <Pct v={fcfYoy} label="1년 전 대비" />
        </div>
        <LineChart labels={fcfChart.labels.map(quarterLabel)} series={cos.map((c, i) => ({ name: c.name, color: c.color, values: fcfChart.values[i] }))} height={240} decimals={1} />
      </Box>
      <Box title="회사별 최근 분기 (십억$)" date={quarterLabel(last.date)}>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full text-right text-xs tabular-nums">
            <thead className="text-zinc-500">
              <tr className="border-b border-zinc-200 dark:border-zinc-800">
                <th className="py-1 text-left font-normal">회사</th>
                <th className="font-normal">분기</th>
                <th className="font-normal">OCF</th>
                <th className="font-normal">CAPEX</th>
                <th className="font-normal">FCF</th>
                <th className="font-normal">4분기 FCF</th>
                <th className="font-normal">CAPEX÷OCF</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map(({ name, color, f }) => {
                const r = ratio(f);
                return (
                  <tr key={name} className={`border-b border-zinc-100 dark:border-zinc-900 ${color ? "" : "font-semibold"}`}>
                    <td className="py-1.5 text-left whitespace-nowrap">
                      {color && <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: color }} />}
                      {name}
                    </td>
                    <td className="text-zinc-500">{quarterLabel(f.date)}</td>
                    <td>{num(f.ocf, 1)}</td>
                    <td>{num(f.capex, 1)}</td>
                    <td className={f.fcf < 0 ? "text-[var(--series-2)]" : ""}>{num(f.fcf, 1)}</td>
                    <td className={(f.ttmFcf ?? 0) < 0 ? "text-[var(--series-2)]" : ""}>{num(f.ttmFcf, 1)}</td>
                    <td className={r != null && r > 100 ? "text-[var(--series-2)]" : ""}>{r == null ? "-" : `${num(r, 0)}%`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-2 text-xs leading-relaxed text-zinc-500">
          분기 FCF는 세금·운전자본 때문에 출렁여서 4분기 합으로도 봄. 회사마다 결산 시점이 달라 최근 분기가 다를 수 있음(합계는 5사 모두 낸 분기까지).
        </div>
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

export function RampCards({ rows }: { rows: MacroRow[] }) {
  const prices = ["AI:RAMP_PRICE:blend", "AI:RAMP_PRICE:openai", "AI:RAMP_PRICE:anthropic"].map((id) => find(rows, id)).filter((r): r is MacroRow => !!r);
  const hasModel = rows.some((r) => r.series_id.startsWith("AI:RAMP_MODEL:"));
  if (!hasModel && !prices.length) return <Empty>Ramp AI Index 데이터 없음. 다음 수집(AI 지표) 때 채워짐.</Empty>;
  const pa = align(prices);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <RampModelBox rows={rows} />
      {prices.length > 0 && (
        <Box title="100만 토큰당 평균 단가 ($, Ramp Token Prices)" date={pa.labels.at(-1)} wide>
          <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm tabular-nums">
            {prices.map((s) => (
              <span key={s.series_id}>
                <span className="text-xs text-zinc-500">{s.name}</span> <span className="font-semibold">${num(s.history.at(-1)?.value, 2)}</span>
                <Pct v={change(s, 28)} label="4주" />
                <Pct v={change(s, 365)} label="1년" />
              </span>
            ))}
          </div>
          <LineChart labels={pa.labels} series={prices.map((s, i) => ({ name: s.name, color: COLORS[i], values: pa.values[i] }))} height={260} decimals={2} />
        </Box>
      )}
    </div>
  );
}

const MODEL_COLORS = [...COLORS, "#7c5cd6", "#5f8f3a"];

// Ramp "Top AI Models": 모델별 기업 토큰 사용량 지수 누적 막대 (사용량/점유율 전환)
function RampModelBox({ rows }: { rows: MacroRow[] }) {
  const models = rows.filter((r) => r.series_id.startsWith("AI:RAMP_MODEL:")).sort((a, b) => a.series_id.localeCompare(b.series_id));
  if (!models.length) return null;
  const { labels, values } = align(models);
  const total = labels.map((_, i) => values.reduce((a, v) => a + (v[i] ?? 0), 0));
  const chg = (back: number) => (total.length > back && total.at(-1 - back) ? (total.at(-1)! / total.at(-1 - back)! - 1) * 100 : null);
  const top = models.find((m) => !m.series_id.endsWith("-other"));
  const topShare = top && total.at(-1) ? ((top.history.at(-1)?.value ?? 0) / total.at(-1)!) * 100 : null;
  return (
    <Box title="모델별 기업 토큰 사용량 (Ramp Top AI Models, 지수)" date={labels.at(-1) && `${labels.at(-1)}까지 1주`} wide>
      <div className="mb-2 text-xl font-semibold tabular-nums">
        {num(total.at(-1), 1)} <span className="text-xs font-normal text-zinc-500">합계 지수</span>
        <Pct v={chg(1)} label="최근 주" />
        <Pct v={chg(4)} label="4주" />
        <Pct v={chg(52)} label="1년" />
        {top && topShare != null && <span className="ml-2 text-xs font-normal text-zinc-500">1위 {top.name} {num(topShare, 1)}%</span>}
      </div>
      <StackedBarChart
        labels={labels}
        series={models.map((m, i) => ({
          name: m.name,
          color: m.series_id.endsWith("-other") ? OTHER : MODEL_COLORS[i % MODEL_COLORS.length],
          values: values[i].map((v) => v ?? 0),
        }))}
        height={300}
      />
    </Box>
  );
}

// DRAMeXchange 메모리 현물가(세션 평균, $): 품목별 작은 선 차트 + 최신값·직전 대비·고점
const SEMI_GROUPS: { title: string; keys: string[] }[] = [
  { title: "DRAM 모듈", keys: ["RDIMM5_32", "UDIMM5_16", "UDIMM4_16"] },
  { title: "DRAM 칩", keys: ["DDR5_16G", "DDR4_16G", "DDR4_8G", "GDDR6_8G"] },
  { title: "NAND 웨이퍼", keys: ["TLC512", "TLC256"] },
];
export const md = (d: string) => `${d.slice(2, 4)}.${d.slice(5, 7)}.${d.slice(8, 10)}`;

export function SemiSpotCards({ rows }: { rows: MacroRow[] }) {
  if (!rows.some((r) => r.series_id.startsWith("AI:SEMI:"))) return <Empty>반도체 현물가 데이터 없음. 다음 수집(반도체 현물가) 때 채워짐.</Empty>;
  return (
    <div className="space-y-4">
      {SEMI_GROUPS.map((g) => {
        const items = g.keys.map((k) => find(rows, `AI:SEMI:${k}`)).filter((r): r is MacroRow => !!r && r.history.length > 0);
        if (!items.length) return null;
        return (
          <div key={g.title}>
            <div className="mb-2 text-xs font-medium text-zinc-500">{g.title}</div>
            <div className="grid gap-4 md:grid-cols-2">
              {items.map((s, i) => (
                <SemiBox key={s.series_id} row={s} color={COLORS[i % COLORS.length]} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SemiBox({ row, color }: { row: MacroRow; color: string }) {
  const h = row.history;
  const last = h.at(-1)!;
  const peak = h.reduce((a, b) => (b.value > a.value ? b : a));
  const fromPeak = (last.value / peak.value - 1) * 100;
  const dec = last.value >= 100 ? 0 : 2;
  return (
    <Box title={`${row.name} (${row.unit})`} date={md(last.date)}>
      <div className="mb-1 text-xl font-semibold tabular-nums">
        ${num(last.value, dec)}
        <Pct v={change(row, 1)} label="직전" />
        <Pct v={change(row, 4)} label="4회 전" />
      </div>
      <div className="mb-2 text-xs text-zinc-500 tabular-nums">
        고점 ${num(peak.value, dec)} ({md(peak.date)}){peak !== last && <> · 고점 대비 <span className="text-[var(--series-2)]">{num(fromPeak, 1)}%</span></>}
        {" "}· 기록 {h.length}개, {md(h[0].date)}~
      </div>
      <LineChart labels={h.map((x) => x.date)} series={[{ name: row.name, color, values: h.map((x) => x.value), dots: h.length <= 120 }]} height={200} decimals={dec} />
    </Box>
  );
}

// 삼성전자·SK하이닉스 12M Fwd EPS: 과거는 월말(컨센서스 추이), 기록 시작 뒤로는 매일
const FEPS = [
  { code: "005930", name: "삼성전자" },
  { code: "000660", name: "SK하이닉스" },
];

// target 날짜 이전 마지막 값 대비 변화율
function changeSince(h: { date: string; value: number }[], days: number) {
  const last = h.at(-1);
  if (!last) return null;
  const t = new Date(last.date);
  t.setDate(t.getDate() - days);
  const iso = t.toISOString().slice(0, 10);
  const prev = [...h].reverse().find((x) => x.date <= iso);
  return prev && prev.value ? (last.value / prev.value - 1) * 100 : null;
}

export function FwdEpsCards({ rows }: { rows: MacroRow[] }) {
  const items = FEPS.map((s) => ({ ...s, row: find(rows, `AI:FEPS:${s.code}`) })).filter((s) => s.row && s.row.history.length);
  if (!items.length) return <Empty>12M Fwd EPS 데이터 없음. 다음 수집(반도체 Fwd EPS) 때 채워짐.</Empty>;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {items.map((s, i) => {
        const h = s.row!.history;
        const last = h.at(-1)!;
        const peak = h.reduce((a, b) => (b.value > a.value ? b : a));
        return (
          <Box key={s.code} title={`${s.name} 12M Fwd EPS (원)`} date={md(last.date)}>
            <div className="mb-1 text-xl font-semibold tabular-nums">
              {num(last.value, 0)}원
              <Pct v={changeSince(h, 30)} label="1개월" />
              <Pct v={changeSince(h, 91)} label="3개월" />
              <Pct v={changeSince(h, 365)} label="1년" />
            </div>
            <div className="mb-2 text-xs text-zinc-500 tabular-nums">
              최고 {num(peak.value, 0)}원 ({md(peak.date)}) · 기록 {h.length}개, {md(h[0].date)}~
            </div>
            <LineChart labels={h.map((x) => x.date)} series={[{ name: s.name, color: COLORS[i], values: h.map((x) => x.value), dots: h.length <= 60 }]} height={220} decimals={0} />
          </Box>
        );
      })}
    </div>
  );
}
