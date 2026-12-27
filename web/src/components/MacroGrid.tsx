import { num } from "@/lib/format";
import { isFearGreed, type MacroRow } from "@/lib/queries";
import { Empty } from "./Card";
import { LineChart, type ChartSeries } from "./LineChart";
import { getTrend, weeklyStats } from "@/lib/trend";
import { TrendNote } from "./TrendNote";
import { BarChart } from "./BarChart";

const TEN = "YF:^TNX";
const TWO = "FRED:DGS2";

// 10년물·2년물을 같은 날짜 축으로 맞춤. 2년물(FRED)은 하루 늦어 빈 날은 직전 값으로 채움 (마지막 발표일까지만)
function alignYields(ten: MacroRow, two: MacroRow) {
  const labels = ten.history.map((h) => h.date);
  const twoMap = new Map(two.history.map((h) => [h.date, h.value]));
  const twoLast = two.history.at(-1)?.date ?? "";
  const twoFirst = two.history[0]?.date ?? "9999";
  let prev: number | null = null;
  const twoVals = labels.map((d) => {
    const v = twoMap.get(d);
    if (v != null) prev = v;
    return d < twoFirst || d > twoLast ? null : prev;
  });
  const tenVals = ten.history.map((h) => h.value);
  const spread = labels.map((_, i) => (tenVals[i] != null && twoVals[i] != null ? Math.round((tenVals[i]! - twoVals[i]!) * 1000) / 1000 : null));
  return { labels, tenVals, twoVals, spread };
}

// 역전(금리차 < 0) 상태 해석
function inversionLevel(labels: string[], spread: (number | null)[]): string | null {
  const idx = spread.map((v, i) => [v, i] as const).filter(([v]) => v != null);
  const last = idx.at(-1);
  if (!last) return null;
  const ym = (i: number) => labels[i].slice(0, 7);
  if (last[0]! < 0) {
    let start = last[1];
    for (let k = idx.length - 1; k >= 0 && idx[k][0]! < 0; k--) start = idx[k][1];
    return `역전 중 (${ym(start)}~): 경기 침체 선행 신호. 과거엔 역전 해소(재스티프닝) 뒤 침체가 온 경우가 많음`;
  }
  const lastNeg = [...idx].reverse().find(([v]) => v! < 0);
  if (lastNeg) return `${ym(lastNeg[1])} 역전 해소 후 재스티프닝 국면: 과거엔 이 시기에 침체·실업 증가가 겹친 경우가 많아 경기 지표 확인 필요`;
  return "정상 구간(장기금리 > 단기금리): 경기 확장기의 일반적 모습";
}

function YieldCard({ ten, two }: { ten: MacroRow; two: MacroRow }) {
  const { labels, tenVals, twoVals, spread } = alignYields(ten, two);
  const lastSpreadIdx = spread.findLastIndex((v) => v != null);
  const lastSpread = spread[lastSpreadIdx];
  const tenTrend = getTrend(TEN, ten.history);
  const spreadHistory = labels.map((date, i) => ({ series_id: "SPREAD:10Y2Y", date, value: spread[i] })).filter((o) => o.value != null);
  const spreadTrend = getTrend("SPREAD:10Y2Y", spreadHistory as MacroRow["history"]);
  if (spreadTrend) spreadTrend.level = inversionLevel(labels, spread);
  return (
    <div className="min-w-0 rounded-md border border-zinc-200 p-3 md:col-span-2 dark:border-zinc-800">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-sm font-medium">미국 10년물·2년물 국채금리와 장단기 금리차</div>
        <div className="text-xs text-zinc-500">{labels.at(-1)}</div>
      </div>
      <div className="mb-2 flex flex-wrap gap-x-4 text-xl font-semibold tabular-nums">
        <span>
          <span className="text-xs font-normal text-zinc-500">10Y </span>
          {num(tenVals.at(-1))}%
        </span>
        <span>
          <span className="text-xs font-normal text-zinc-500">2Y </span>
          {num(two.history.at(-1)?.value)}%
        </span>
        <span className={lastSpread != null && lastSpread < 0 ? "text-[var(--series-2)]" : ""}>
          <span className="text-xs font-normal text-zinc-500">10Y−2Y </span>
          {lastSpread == null ? "-" : `${lastSpread > 0 ? "+" : ""}${num(lastSpread, 2)}%p`}
        </span>
      </div>
      <LineChart
        labels={labels}
        series={[
          { name: "10년물", color: "var(--series-1)", values: tenVals },
          { name: "2년물", color: "var(--series-2)", values: twoVals },
        ]}
        height={240}
        decimals={2}
      />
      <div className="mt-3 mb-1 text-xs text-zinc-600 dark:text-zinc-400">장단기 금리차 (10Y−2Y, %p) · 주황 음영 = 역전 구간</div>
      <BarChart labels={labels} values={spread} name="10Y−2Y" height={150} decimals={2} posColor="var(--series-3)" />
      <div className="grid gap-2 md:grid-cols-2">
        {tenTrend && <TrendNote trend={tenTrend} unit="%" />}
        {spreadTrend && <TrendNote trend={spreadTrend} unit="%" />}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-zinc-400">
        2년물은 앞으로 2년간 연준 기준금리 기대를, 10년물은 장기 성장·물가 기대를 주로 반영함. 평소엔 오래 빌려줄수록 금리가 높아 금리차가 +인데,
        0 아래(역전)는 시장이 &quot;곧 경기가 나빠져 금리를 내릴 것&quot;이라 본다는 뜻. 1980년 이후 미국 침체 전에는 거의 늘 역전이 있었고, 침체는 보통 역전 6~24개월 뒤,
        금리차가 다시 +로 올라서는(재스티프닝) 시점 전후에 시작됐음. 10년물은 Yahoo(^TNX), 2년물은 FRED(DGS2) 종가로 계산.
      </p>
    </div>
  );
}

// 월간 지표는 날짜가 "그 달 1일"로 저장돼 있어 오래된 값처럼 보임 → "10월분 · 다음 발표 12/1"로 표시
const MONTHLY: Record<string, string> = {
  "ISM:MANUFACTURING_PMI": "ISM",
  "FRED:CPIAUCSL": "CPI",
  "FRED:CPILFESL": "CPI",
  "FRED:UNRATE": "JOBS",
  "FRED:PAYEMS": "JOBS",
  "SHIP:AIR_ASIA_US": "BLS",
};

// 막대로 그리는 지표 (전월 대비 증감, EIA 분기 통과량). 세계 석유 공급량은 96~108 사이라 0부터 그리는 막대로는 변화가 안 보여 선으로
const QUARTERLY = (id: string) => id.startsWith("HORMUZ:EIA_");
const BAR = ["FRED:PAYEMS", "HORMUZ:EIA_CRUDE", "HORMUZ:EIA_PRODUCTS", "HORMUZ:EIA_LNG"];

// ISM은 기준 달 다음 달 첫 영업일(주말·1/1 제외)에 발표. month는 0부터라 ismRelease(y, m+1)은 m월(1부터)분의 다음 달분 발표일
function ismRelease(year: number, month: number): Date {
  const d = new Date(Date.UTC(year, month, 1)); // month는 0부터 셈
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || (d.getUTCMonth() === 0 && d.getUTCDate() === 1)) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

function dateLabel(seriesId: string, date?: string): string | undefined {
  if (date && QUARTERLY(seriesId)) {
    const [y, m] = date.split("-").map(Number);
    return `${y}년 ${Math.floor((m - 1) / 3) + 1}분기 · 매달 STEO 때 갱신`;
  }
  if (!date || !MONTHLY[seriesId]) return date;
  const [y, m] = date.split("-").map(Number);
  const label = `${y}년 ${m}월분`;
  if (MONTHLY[seriesId] === "CPI") return `${label} · 다음 달 중순 발표`;
  if (MONTHLY[seriesId] === "BLS") return `${label} · 수출입 물가 발표 때(다음 달 중순)`;
  if (MONTHLY[seriesId] === "JOBS") return `${label} · 고용보고서, 보통 다음 달 첫 금요일 발표`;
  const next = ismRelease(y, m + 1); // 다음 달분 발표일 (Date.UTC가 13월 이상은 다음 해로 넘김)
  return `${label} · 다음 발표 ${next.getUTCMonth() + 1}/${next.getUTCDate()}`;
}

// 분기 값은 x축을 "'25.2Q"처럼 짧게 (날짜 글자가 길어 휴대폰에서 겹침)
const quarterLabel = (d: string) => `'${d.slice(2, 4)}.${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1}Q`;
const xLabels = (s: MacroRow) => s.history.map((h) => (QUARTERLY(s.series_id) ? quarterLabel(h.date) : h.date));

// 실제 값 + (있으면) 발표 전 시장 예상치 점선. 예상치만 있는 다음 달(미발표)도 x축에 넣음
function chartData(s: MacroRow) {
  // 버핏지수는 장기 평균선을 같이 그림
  const st = s.series_id.startsWith("VAL:BUFFETT_") ? weeklyStats(s.history) : null;
  if (st)
    return {
      labels: xLabels(s),
      series: [
        { name: s.name, color: "var(--series-1)", values: s.history.map((h) => h.value) },
        { name: `${s.history[0].date.slice(0, 4)}년~ 평균`, color: "var(--series-2)", values: s.history.map(() => Math.round(st.avg)), dashed: true },
      ],
    };
  if (!s.expected?.length && !s.forecast?.length)
    return { labels: xLabels(s), series: [{ name: s.name, color: "var(--series-1)", values: s.history.map((h) => h.value) }] };
  const start = s.history[0]?.date ?? "";
  const last = s.history.at(-1);
  const actual = new Map(s.history.map((h) => [h.date, h.value]));
  const exp = new Map((s.expected ?? []).filter((e) => e.date >= start).map((e) => [e.date, e.value]));
  // 전망은 실제 마지막 값에서 이어지게 그 점을 첫 점으로 넣음. 월간 사이 빈 달은 선으로 이어지도록 보간
  const fc = new Map((s.forecast ?? []).filter((f) => !last || f.date > last.date).map((f) => [f.date, f.value]));
  if (last && fc.size) fc.set(last.date, last.value);
  const labels = [...new Set([...actual.keys(), ...exp.keys(), ...monthsUntil(last?.date, [...fc.keys()].sort().at(-1))])].sort();
  const series: ChartSeries[] = [
    { name: "실제", color: "var(--series-1)", values: labels.map((d) => actual.get(d) ?? null) },
  ];
  if (exp.size) series.push({ name: "시장 예상치", color: "var(--series-2)", values: labels.map((d) => exp.get(d) ?? null), dashed: true, dots: true });
  if (fc.size > 1) series.push({ name: "향후 전망", color: "var(--series-3)", values: labels.map((d) => fc.get(d) ?? null), dashed: true, dots: true, connect: true });
  return { labels, series };
}

// 실제 마지막 달 다음부터 전망 마지막 달까지 (YYYY-MM-01)
function monthsUntil(from?: string, to?: string): string[] {
  if (!from || !to) return [];
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  while (true) {
    m += 1;
    if (m > 12) [y, m] = [y + 1, 1];
    const d = `${y}-${String(m).padStart(2, "0")}-01`;
    if (d > to) return out;
    out.push(d);
  }
}

// 최근 발표 달의 예상 대비 결과, 다음 발표 예상치
function ExpectedLine({ row }: { row: MacroRow }) {
  const last = row.history.at(-1);
  const expLast = row.expected?.find((e) => e.date === last?.date);
  const next = row.expected?.filter((e) => !last || e.date > last.date).at(-1);
  const diff = last && expLast ? Math.round((last.value - expLast.value) * 10) / 10 : null;
  const far = row.forecast?.filter((f) => !last || f.date > last.date).at(-1);
  if (!expLast && !next && !far) return null;
  return (
    <div className="-mt-1 mb-2 flex flex-wrap gap-x-3 text-xs text-zinc-500">
      {expLast && last && (
        <span>
          예상 {num(expLast.value, 1)} →{" "}
          <span className={diff! > 0 ? "text-[var(--series-2)]" : diff! < 0 ? "text-[var(--series-1)]" : ""}>
            {diff === 0 ? "예상 부합" : `예상보다 ${diff! > 0 ? "높음" : "낮음"} (${diff! > 0 ? "+" : ""}${num(diff, 1)}%p)`}
          </span>
        </span>
      )}
      {next && <span>다음 발표({Number(next.date.slice(5, 7))}월분) 예상 {num(next.value, 1)}</span>}
      {far && <span>전망 {far.date.slice(2, 4)}년 {Number(far.date.slice(5, 7))}월 {num(far.value, 1)}</span>}
    </div>
  );
}

// 투자 지표: 지표마다 축이 있는 큰 선 그래프, 2열 배치
export function MacroGrid({ rows }: { rows: MacroRow[] }) {
  if (rows.length === 0) return <Empty>수집된 지표가 없음. 수집기를 한 번 실행하면 표시됨.</Empty>;
  const ten = rows.find((r) => r.series_id === TEN);
  const two = rows.find((r) => r.series_id === TWO);
  const yieldCard = ten && two && two.history.length > 1;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {rows.map((s) => {
        if (yieldCard && s.series_id === TWO) return null;
        if (yieldCard && s.series_id === TEN) return <YieldCard key={TEN} ten={ten} two={two} />;
        const last = s.history.at(-1);
        const first = s.history[0];
        const trend = getTrend(s.series_id, s.history);
        return (
          <div key={s.series_id} className="rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-sm font-medium">{s.name}</div>
              <div className="text-xs text-zinc-500">{dateLabel(s.series_id, last?.date)}</div>
            </div>
            <div className="mb-2 text-xl font-semibold tabular-nums">
              {s.series_id === "FRED:PAYEMS" && last && last.value > 0 ? "+" : ""}
              {num(last?.value)} <span className="text-xs font-normal text-zinc-500">{s.unit}</span>
              {first && last && !BAR.includes(s.series_id) && (
                <span className="ml-2 text-xs font-normal text-zinc-500">
                  {first.date.slice(0, 7)} {num(first.value)}
                </span>
              )}
            </div>
            {(s.expected || s.forecast) && <ExpectedLine row={s} />}
            {BAR.includes(s.series_id) ? (
              <BarChart labels={xLabels(s)} values={s.history.map((h) => h.value)} name={s.name} height={240} decimals={QUARTERLY(s.series_id) ? 1 : 0} />
            ) : (
              <LineChart
                {...chartData(s)}
                height={240}
                decimals={2}
                domain={isFearGreed(s.series_id) ? [0, 100] : undefined}
              />
            )}
            {trend && <TrendNote trend={trend} unit={s.unit} />}
          </div>
        );
      })}
    </div>
  );
}
