import { num } from "@/lib/format";
import type { MacroObservation } from "@/lib/db";
import type { MacroRow } from "@/lib/queries";
import { Empty } from "./Card";
import { LineChart, type ChartSeries } from "./LineChart";

// 1년을 7일 칸 52개로 나눔 (날짜가 해마다 조금씩 달라도 같은 시기끼리 겹쳐 보려고)
const SLOTS = 52;
const slotOf = (d: string) => {
  const t = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  const doy = Math.floor((t - Date.UTC(+d.slice(0, 4), 0, 1)) / 86400_000);
  return Math.min(SLOTS - 1, Math.floor(doy / 7));
};
const SLOT_LABELS = Array.from({ length: SLOTS }, (_, i) => {
  const d = new Date(Date.UTC(2001, 0, 1 + i * 7));
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
});
const GRAY = "#a1a1aa";
const YEAR_COLORS = ["var(--series-3)", "var(--series-2)", "var(--series-1)"]; // 재작년·작년·올해

// 연도별로 같은 시기끼리 겹친 선 + 직전 5년 평균(EIA 방식: 올해 제외 5년)
function seasonal(points: MacroObservation[]) {
  const byYear = new Map<number, (number | null)[]>();
  for (const p of points) {
    const y = +p.date.slice(0, 4);
    if (!byYear.has(y)) byYear.set(y, Array(SLOTS).fill(null));
    byYear.get(y)![slotOf(p.date)] = p.value;
  }
  const year = Math.max(...byYear.keys());
  const avgYears = [1, 2, 3, 4, 5].map((k) => byYear.get(year - k)).filter((v): v is (number | null)[] => !!v);
  const avg = Array.from({ length: SLOTS }, (_, i) => {
    const vs = avgYears.map((v) => v[i]).filter((v): v is number => v !== null);
    return vs.length === avgYears.length && vs.length > 0 ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
  });
  const series: ChartSeries[] = [{ name: `5년 평균 (${year - 5}~${year - 1})`, color: GRAY, values: avg, dashed: true }];
  [year - 2, year - 1, year].forEach((y, i) => {
    const v = byYear.get(y);
    if (v) series.push({ name: String(y), color: YEAR_COLORS[i], values: v, connect: true });
  });
  return { year, avg, byYear, series };
}

function Panel({ title, sub, value, children, note }: { title: string; sub?: string; value?: React.ReactNode; children: React.ReactNode; note?: string }) {
  return (
    <div className="min-w-0 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-sm font-medium">{title}</div>
        {sub && <div className="text-xs text-zinc-500">{sub}</div>}
      </div>
      {value && <div className="mb-2 text-xl font-semibold tabular-nums">{value}</div>}
      {children}
      {note && <p className="mt-2 text-xs leading-relaxed text-zinc-400">{note}</p>}
    </div>
  );
}

const Unit = ({ children }: { children: React.ReactNode }) => <span className="text-xs font-normal text-zinc-500">{children}</span>;
const signed = (v: number, d = 0) => `${v > 0 ? "+" : ""}${num(v, d)}`;
const month = (d?: string) => (d ? `${d.slice(0, 4)}년 ${+d.slice(5, 7)}월분` : "");

function Storage({ row }: { row: MacroRow }) {
  const h = row.history;
  const last = h.at(-1)!;
  const { avg, byYear, series, year } = seasonal(h);
  const slot = slotOf(last.date);
  const avgNow = avg[slot];
  const lastYear = byYear.get(year - 1)?.[slot] ?? null;
  // 주간 변화량 = 이번 주 − 지난주 (EIA 발표 순변동과 같음, 재분류 주만 조금 다를 수 있음)
  const changes: MacroObservation[] = h.slice(1).map((p, i) => ({ ...p, value: p.value - h[i].value }));
  const ch = seasonal(changes.filter((c) => c.date >= `${year - 5}-01-01`));
  const lastCh = changes.at(-1);
  return (
    <>
      <Panel
        title="미국 천연가스 재고 (하위 48개 주)"
        sub={`${last.date} 주 · 매주 목요일 발표`}
        value={
          <>
            {num(last.value, 0)} <Unit>Bcf</Unit>
            <span className="ml-2 text-xs font-normal text-zinc-500">
              {avgNow !== null && <>5년 평균 대비 {signed(((last.value - avgNow) / avgNow) * 100, 1)}%</>}
              {lastYear !== null && <> · 작년 대비 {signed(((last.value - lastYear) / lastYear) * 100, 1)}%</>}
            </span>
          </>
        }
        note="재고는 겨울(11~3월)에 줄고 봄~가을에 쌓임. 같은 시기 5년 평균보다 낮으면 공급이 빠듯하다는 뜻이라 가스 가격에 위쪽 압력, 높으면 반대."
      >
        <LineChart labels={SLOT_LABELS} series={series} height={240} decimals={0} />
      </Panel>
      <Panel
        title="미국 천연가스 재고 주간 변화량"
        sub={`${last.date} 주`}
        value={
          lastCh && (
            <>
              {signed(lastCh.value)} <Unit>Bcf</Unit>
              {ch.avg[slot] !== null && <span className="ml-2 text-xs font-normal text-zinc-500">5년 평균 {signed(ch.avg[slot]!)}</span>}
            </>
          )
        }
        note="+는 주입(재고 증가), −는 인출. 같은 주의 5년 평균보다 인출이 크면(더 큰 −) 수요가 강하거나 공급이 부족하다는 신호."
      >
        <LineChart labels={SLOT_LABELS} series={ch.series} height={240} decimals={0} />
      </Panel>
    </>
  );
}

function Simple({ row, note, decimals = 1 }: { row: MacroRow; note?: string; decimals?: number }) {
  const last = row.history.at(-1);
  return (
    <Panel title={row.name} sub={month(last?.date)} value={last && <>{num(last.value, decimals)} <Unit>{row.unit}</Unit></>} note={note}>
      <LineChart labels={row.history.map((h) => h.date)} series={[{ name: row.name, color: "var(--series-1)", values: row.history.map((h) => h.value) }]} height={240} decimals={decimals} />
    </Panel>
  );
}

// 같은 단위 지표 여러 개를 한 차트에 (날짜 합집합 축). 전망(forecast)은 같은 색 점선
function Multi({ title, rows, names, unit, decimals, note }: { title: string; rows: MacroRow[]; names: string[]; unit: string; decimals: number; note?: string }) {
  const colors = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
  const maps = rows.map((r) => new Map(r.history.map((h) => [h.date, h.value])));
  const fcs = rows.map((r) => {
    const last = r.history.at(-1);
    const m = new Map((r.forecast ?? []).filter((f) => !last || f.date > last.date).map((f) => [f.date, f.value]));
    if (last && m.size) m.set(last.date, last.value); // 실제 마지막 값에서 이어지게
    return m;
  });
  const labels = [...new Set([...maps.flatMap((m) => [...m.keys()]), ...fcs.flatMap((m) => [...m.keys()])])].sort();
  const series: ChartSeries[] = rows.map((_, i) => ({ name: names[i], color: colors[i], values: labels.map((d) => maps[i].get(d) ?? null) }));
  rows.forEach((_, i) => {
    if (fcs[i].size > 1) series.push({ name: `${names[i]} 전망`, color: colors[i], values: labels.map((d) => fcs[i].get(d) ?? null), dashed: true, connect: true });
  });
  const last = rows[0].history.at(-1);
  return (
    <Panel
      title={title}
      sub={month(last?.date)}
      value={
        <span className="text-sm font-normal text-zinc-500">
          {rows.map((r, i) => (
            <span key={r.series_id} className="mr-3">
              {names[i]} <b className="font-semibold text-zinc-900 dark:text-zinc-100">{num(r.history.at(-1)?.value, decimals)}</b>
            </span>
          ))}
          <Unit>{unit}</Unit>
        </span>
      }
      note={note}
    >
      <LineChart labels={labels} series={series} height={240} decimals={decimals} />
    </Panel>
  );
}

export function GasCharts({ rows }: { rows: MacroRow[] }) {
  const get = (id: string) => rows.find((r) => r.series_id === id && r.history.length > 1);
  const storage = get("NG:STORAGE");
  const [cons, power, prod, oil, gas] = ["NG:CONSUMPTION", "NG:POWER", "NG:PRODUCTION", "RIG:OIL", "RIG:GAS"].map(get);
  const shale = ["SHALE:PERMIAN", "SHALE:BAKKEN", "SHALE:EAGLEFORD"].map(get);
  if (!storage && !cons && !oil) return <Empty>수집된 지표가 없음. 수집기를 한 번 실행하면 표시됨.</Empty>;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {storage && <Storage row={storage} />}
      {cons && <Simple row={cons} decimals={0} note="겨울 난방 때 가장 많고, 여름엔 냉방 전력 수요로 한 번 더 오름." />}
      {power && <Simple row={power} decimals={0} note="발전용은 여름(냉방)에 가장 많음. 데이터센터 전력 수요가 늘면 해마다 여름 고점이 높아지는지 볼 것." />}
      {prod && <Simple row={prod} note="건조가스(판매 가능한 천연가스) 기준 하루 평균. EIA 월간 통계라 2~3달 늦게 나옴." />}
      {oil && gas && (
        <Multi
          title="미국 원유·가스 리그 수"
          rows={[oil, gas]}
          names={["원유 리그", "가스 리그"]}
          unit="개"
          decimals={0}
          note="Baker Hughes 주간 집계의 월평균(EIA). 리그 수는 보통 6~9개월 뒤 생산량에 반영됨."
        />
      )}
      {shale.every(Boolean) && (
        <Multi
          title="미국 주요 셰일오일 생산량"
          rows={shale as MacroRow[]}
          names={["Permian", "Bakken", "Eagle Ford"]}
          unit="백만 b/d"
          decimals={2}
          note="EIA 지역별 원유 생산(2024년 중반까지 DPR, 이후 STEO). 점선은 이번 달 STEO 전망."
        />
      )}
    </div>
  );
}
