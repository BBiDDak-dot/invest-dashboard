import { num } from "@/lib/format";
import type { MacroRow } from "@/lib/queries";
import { Empty } from "./Card";
import type { ExportItem } from "./ExportCharts";
import { LineChart } from "./LineChart";

// collector/exports_prelim.py ITEMS 순서
const ORDER = ["TOTAL", "SEMI", "COMPUTER", "CAR", "AUTOPARTS", "PETRO", "SHIP", "STEEL", "WIRELESS", "PRECISION", "APPLIANCE"];
type Kind = "10" | "20" | "M"; // 1~10일, 1~20일, 월 전체
const KIND_LABEL: Record<Kind, string> = { "10": "1~10일", "20": "1~20일", M: "월 전체" };

const kindOf = (d: string): Kind => (d.endsWith("-10") ? "10" : d.endsWith("-20") ? "20" : "M");
const ymOf = (d: string) => d.slice(0, 7);
const prevYear = (ym: string) => `${Number(ym.slice(0, 4)) - 1}${ym.slice(4)}`;
const prevMonth = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

type Item = { key: string; name: string; at: Map<string, number> }; // "YYYY-MM|kind" → 누계(백만$)

function build(rows: MacroRow[]): Item[] {
  return rows
    .map((r) => ({ key: r.series_id.slice(5), name: r.name, at: new Map(r.history.map((h) => [`${ymOf(h.date)}|${kindOf(h.date)}`, h.value])) }))
    .sort((a, b) => (ORDER.indexOf(a.key) + 1 || 99) - (ORDER.indexOf(b.key) + 1 || 99));
}

function yoy(it: Item, ym: string, k: Kind) {
  const a = it.at.get(`${ym}|${k}`);
  const b = it.at.get(`${prevYear(ym)}|${k}`);
  return a != null && b ? (a / b - 1) * 100 : null;
}

function Cell({ it, ym, k }: { it: Item; ym: string; k: Kind }) {
  const v = it.at.get(`${ym}|${k}`);
  if (v == null) return <td className="px-2 py-1.5 text-right text-zinc-300 dark:text-zinc-600">-</td>;
  const y = yoy(it, ym, k);
  return (
    <td className="px-2 py-1.5 text-right tabular-nums">
      <div>{num(v / 100, 1)}</div>
      {y != null && <div className={`text-[11px] ${y >= 0 ? "text-[var(--series-3)]" : "text-[var(--series-2)]"}`}>{y >= 0 ? "+" : ""}{num(y, 1)}%</div>}
    </td>
  );
}

// 다음 발표: 마지막 발표 다음 차례 (1~10일 → 21일, 1~20일 → 다음 달 1일, 월 전체 → 다음 달 11일)
function nextRelease(ym: string, k: Kind) {
  const m = Number(ym.slice(5));
  const nm = (m % 12) + 1;
  if (k === "10") return `${m}/21 ${m}월 1~20일`;
  if (k === "20") return `${nm}/1 ${m}월 전체`;
  return `${nm}/11 ${nm}월 1~10일`;
}

// 월간 확정치(HS코드) 금액÷중량 단가의 전년 같은 달 대비(%). 잠정치 API엔 중량이 없어 확정치로 그림
const PRICE_KEYS: [string, string][] = [["DRAM_ALL", "var(--series-1)"], ["NAND", "var(--series-2)"], ["MCP", "var(--series-3)"], ["SSD", "var(--series-4)"]];

function PriceYoy({ items }: { items: ExportItem[] }) {
  const picked = PRICE_KEYS.flatMap(([k, color]) => {
    const it = items.find((i) => i.key === k);
    return it ? [{ it, color }] : [];
  });
  if (picked.length === 0) return null;
  const labels = [...new Set(picked.flatMap(({ it }) => it.labels))].sort().slice(-24);
  const series = picked.map(({ it, color }) => {
    const at = new Map(it.labels.map((l, i) => [l, it.price[i]]));
    return {
      name: it.name,
      color,
      values: labels.map((l) => {
        const a = at.get(l);
        const b = at.get(`${Number(l.slice(0, 4)) - 1}${l.slice(4)}`);
        return a != null && b ? (a / b - 1) * 100 : null;
      }),
    };
  });
  return (
    <div className="min-w-0">
      <div className="mb-1 text-sm text-zinc-500">수출 단가($/kg) 전년 같은 달 대비 (%), 월간 확정치 · 최근 2년</div>
      <LineChart labels={labels.map((l) => `'${l.slice(2, 4)}.${l.slice(5, 7)}`)} series={series} height={200} decimals={0} />
      <p className="mt-1 text-xs text-zinc-400">잠정치에는 중량이 없어 단가는 매월 15일경 나오는 HS코드 확정치(금액÷순중량)로 계산함. 최근 달은 {labels.at(-1)}.</p>
      <div className="mb-1 mt-4 text-sm text-zinc-500">수출 단가 ($/kg), 월간 확정치 · 최근 2년</div>
      {/* 품목마다 단가 수준이 크게 달라(수만~수백 $/kg) 한 축에 겹치지 않고 따로 그림 */}
      <div className="grid gap-4 md:grid-cols-2">
        {picked.map(({ it, color }) => {
          const at = new Map(it.labels.map((l, i) => [l, it.price[i]]));
          const vals = labels.map((l) => at.get(l) ?? null);
          const lastV = vals.filter((v): v is number => v != null).at(-1);
          const d = lastV == null ? 0 : lastV >= 100 ? 0 : lastV >= 10 ? 1 : 2;
          return (
            <div key={it.key} className="min-w-0">
              <div className="text-xs text-zinc-500">
                {it.name} <span className="tabular-nums text-zinc-900 dark:text-zinc-100">{lastV == null ? "-" : num(lastV, d)}</span> $/kg
              </div>
              <LineChart labels={labels.map((l) => `'${l.slice(2, 4)}.${l.slice(5, 7)}`)} series={[{ name: `${it.name}($/kg)`, color, values: vals }]} height={160} decimals={d} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ExportPrelim({ rows, priceItems = [] }: { rows: MacroRow[]; priceItems?: ExportItem[] }) {
  const items = build(rows);
  const total = items.find((i) => i.key === "TOTAL");
  if (!total || total.at.size === 0) {
    return <Empty>잠정치 없음. data.go.kr &quot;관세청_수출 주요품목별 10일 단위 잠정치 통계&quot; 활용신청 후 수집(only=&quot;수출 잠정치&quot;)을 돌리면 표시됨.</Empty>;
  }
  const dates = rows.find((r) => r.series_id === "EXPP:TOTAL")!.history.map((h) => h.date);
  const last = dates.at(-1)!;
  const lastKind = kindOf(last);
  // 이번 달 표: 마지막 발표가 월 전체면 그 달, 아니면 진행 중인 달. 옆에 전월 전체
  const cur = ymOf(last);
  const prev = prevMonth(cur);
  const cols: { ym: string; k: Kind; label: string }[] = [
    { ym: cur, k: "10", label: `${cur.slice(5)}월 1~10일` },
    { ym: cur, k: "20", label: `${cur.slice(5)}월 1~20일` },
    { ym: cur, k: "M", label: `${cur.slice(5)}월 전체` },
    { ym: prev, k: "M", label: `${prev.slice(5)}월 전체` },
  ];

  // 발표마다 전년 동기 대비(%) 추이: 총수출·반도체, 최근 2년
  const recent = dates.filter((d) => d >= `${Number(cur.slice(0, 4)) - 2}${cur.slice(4)}`);
  const semi = items.find((i) => i.key === "SEMI");
  const series = [total, semi].filter((x): x is Item => !!x).map((it, i) => ({
    name: it.name,
    color: i === 0 ? "var(--series-1)" : "var(--series-2)",
    values: recent.map((d) => yoy(it, ymOf(d), kindOf(d))),
  }));
  const label = (d: string) => `'${d.slice(2, 4)}.${d.slice(5, 7)} ${{ "10": "10일", "20": "20일", M: "월" }[kindOf(d)]}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <div>
          최근 발표: <b>{cur} {KIND_LABEL[lastKind]}</b>
        </div>
        <div className="text-xs text-zinc-500">
          다음 발표: {nextRelease(cur, lastKind)}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] text-sm">
          <thead>
            <tr className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
              <th className="px-2 py-1.5 text-left font-normal">품목 (억$, 전년 동기 대비)</th>
              {cols.map((c) => (
                <th key={c.label} className="px-2 py-1.5 text-right font-normal">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.key} className={`border-b border-zinc-100 dark:border-zinc-900 ${it.key === "TOTAL" ? "font-medium" : ""}`}>
                <td className="px-2 py-1.5">{it.name}</td>
                {cols.map((c) => (
                  <Cell key={c.label} it={it} ym={c.ym} k={c.k} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="min-w-0">
        <div className="mb-1 text-sm text-zinc-500">발표별 전년 동기 대비 (%), 최근 2년</div>
        <LineChart labels={recent.map(label)} series={series} height={200} decimals={1} />
      </div>
      <PriceYoy items={priceItems} />
    </div>
  );
}
