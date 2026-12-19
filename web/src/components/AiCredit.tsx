import { CDS_NEWS } from "@/lib/cdsNews";
import { num } from "@/lib/format";
import type { MacroRow } from "@/lib/queries";
import { BarChart } from "./BarChart";
import { Box, COLORS, Pct, find, md } from "./AiCycle";
import { Empty } from "./Card";
import { LineChart } from "./LineChart";

type Pt = { date: string; value: number };

// target 일수 전 이전 마지막 값
function valueBefore(h: Pt[], days: number) {
  const last = h.at(-1);
  if (!last) return null;
  const t = new Date(last.date);
  t.setDate(t.getDate() - days);
  const iso = t.toISOString().slice(0, 10);
  return [...h].reverse().find((x) => x.date <= iso) ?? null;
}

// 여러 계열을 날짜 합집합 축으로 (빈 칸은 null, connect로 이어 그림)
function union(list: Pt[][]) {
  const labels = [...new Set(list.flatMap((h) => h.map((x) => x.date)))].sort();
  return { labels, values: list.map((h) => { const m = new Map(h.map((x) => [x.date, x.value])); return labels.map((d) => m.get(d) ?? null); }) };
}

// ---------- 고정거래가 ----------

const CONTRACT_GROUPS = [
  { title: "PC DRAM 칩", keys: ["DDR4_8G", "DDR4_16G"] },
  { title: "노트북 DRAM 모듈", keys: ["SODIMM5_8", "SODIMM4_8", "SODIMM4_16"] },
  { title: "NAND·SSD", keys: ["NAND128", "NAND64", "SSD1T", "SSD512"] },
];

export function ContractCards({ rows }: { rows: MacroRow[] }) {
  if (!rows.some((r) => r.series_id.startsWith("AI:CONTRACT:"))) return <Empty>고정거래가 데이터 없음. 다음 전체 수집(반도체 계약가) 때 채워짐.</Empty>;
  const spot = find(rows, "AI:SEMI:DDR4_8G");
  const contract = find(rows, "AI:CONTRACT:DDR4_8G");
  return (
    <div className="space-y-4">
      {spot && contract && contract.history.length > 0 && <SpotVsContract spot={spot.history} contract={contract.history} />}
      {CONTRACT_GROUPS.map((g) => {
        const items = g.keys.map((k) => find(rows, `AI:CONTRACT:${k}`)).filter((r): r is MacroRow => !!r && r.history.length > 0);
        if (!items.length) return null;
        return (
          <div key={g.title}>
            <div className="mb-2 text-xs font-medium text-zinc-500">{g.title}</div>
            <div className="grid gap-4 md:grid-cols-2">
              {items.map((s, i) => (
                <ContractBox key={s.series_id} row={s} color={COLORS[i % COLORS.length]} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ContractBox({ row, color }: { row: MacroRow; color: string }) {
  const h = row.history;
  const last = h.at(-1)!;
  const m1 = valueBefore(h, 25);
  const y1 = valueBefore(h, 360);
  const dec = last.value >= 100 ? 0 : 2;
  return (
    <Box title={`${row.name} (${row.unit})`} date={md(last.date)}>
      <div className="mb-1 text-xl font-semibold tabular-nums">
        ${num(last.value, dec)}
        <Pct v={m1 ? (last.value / m1.value - 1) * 100 : null} label="전월" />
        <Pct v={y1 ? (last.value / y1.value - 1) * 100 : null} label="1년" />
      </div>
      <div className="mb-2 text-xs text-zinc-500">기록 {h.length}개, {md(h[0].date)}~</div>
      <LineChart labels={h.map((x) => x.date)} series={[{ name: row.name, color, values: h.map((x) => x.value), dots: h.length <= 60 }]} height={200} decimals={dec} />
    </Box>
  );
}

function SpotVsContract({ spot, contract }: { spot: Pt[]; contract: Pt[] }) {
  const from = contract[0].date < spot[0].date ? contract[0].date : spot[0].date;
  const { labels, values } = union([spot.filter((x) => x.date >= from), contract]);
  const lastS = spot.at(-1)!;
  const lastC = contract.at(-1)!;
  return (
    <Box title="DDR4 8Gb 현물가 vs 고정거래가 ($/개)" date={`현물 ${md(lastS.date)} · 고정 ${md(lastC.date)}`} wide>
      <div className="mb-2 text-sm tabular-nums">
        현물 <b>${num(lastS.value, 2)}</b> · 고정 <b>${num(lastC.value, 2)}</b>
        <span className="ml-2 text-xs text-zinc-500">현물 프리미엄 {num((lastS.value / lastC.value - 1) * 100, 0)}%</span>
      </div>
      <LineChart
        labels={labels}
        series={[
          { name: "현물가(세션 평균)", color: "var(--series-1)", values: values[0], connect: true },
          { name: "고정거래가(월)", color: "var(--series-2)", values: values[1], connect: true, dots: true },
        ]}
        height={240}
        decimals={2}
      />
      <p className="mt-1 text-xs text-zinc-500">현물가가 고정거래가보다 높으면 다음 계약가 인상 압력, 현물가가 먼저 꺾이면 계약가 상승세 둔화 신호로 봄.</p>
    </Box>
  );
}

// ---------- 대만 메모리 월매출 ----------

const TW = [
  { id: "AI:TWREV:2408", name: "난야(Nanya)", desc: "범용 D램" },
  { id: "AI:TWREV:2344", name: "윈본드(Winbond)", desc: "스페셜티 D램·NOR·NAND" },
];

export function MemoryRevCards({ rows }: { rows: MacroRow[] }) {
  const items = TW.map((c) => ({ ...c, rev: find(rows, `${c.id}:REV`), yoy: find(rows, `${c.id}:YOY`) })).filter((c) => c.rev && c.rev.history.length);
  if (!items.length) return <Empty>난야·윈본드 월매출 없음. 다음 전체 수집(AI 지표) 때 채워짐.</Empty>;
  const ym = (d: string) => d.slice(0, 7);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {items.map((c, i) => {
        const h = c.rev!.history;
        const last = h.at(-1)!;
        const lastYoy = c.yoy?.history.at(-1)?.value ?? null;
        return (
          <Box key={c.id} title={`${c.name} 월매출 (십억 NT$) · ${c.desc}`} date={ym(last.date)}>
            <div className="mb-2 text-xl font-semibold tabular-nums">
              {num(last.value, 2)} <span className="text-xs font-normal text-zinc-500">십억 NT$</span>
              <Pct v={lastYoy} label="YoY" />
            </div>
            <BarChart labels={h.map((x) => ym(x.date))} values={h.map((x) => x.value)} name="월매출" height={200} decimals={2} posColor={COLORS[i]} />
          </Box>
        );
      })}
    </div>
  );
}

// ---------- 부도거리(Merton) ----------

const CREDIT = [
  { t: "CRWV", name: "코어위브", group: "neo" },
  { t: "NBIS", name: "네비우스", group: "neo" },
  { t: "ORCL", name: "오라클", group: "neo" },
  { t: "META", name: "메타", group: "big" },
  { t: "MSFT", name: "마이크로소프트", group: "big" },
  { t: "AMZN", name: "아마존", group: "big" },
  { t: "GOOGL", name: "알파벳", group: "big" },
];

const pdText = (v: number | null | undefined) => (v == null ? "-" : v < 0.01 ? "<0.01%" : `${num(v, v < 1 ? 2 : 1)}%`);

export function CreditRiskCards({ rows }: { rows: MacroRow[] }) {
  const items = CREDIT.map((c, i) => ({ ...c, color: COLORS[i % COLORS.length], dd: find(rows, `AI:DD:${c.t}`), pd: find(rows, `AI:PD:${c.t}`) })).filter((c) => c.dd && c.dd.history.length);
  if (!items.length) return <Empty>부도 위험 데이터 없음. 다음 전체 수집(부도 위험) 때 채워짐.</Empty>;
  const chart = (group: string, title: string) => {
    const list = items.filter((c) => c.group === group);
    if (!list.length) return null;
    const { labels, values } = union(list.map((c) => c.dd!.history));
    return (
      <Box title={title} date={labels.at(-1) && md(labels.at(-1)!)}>
        <LineChart labels={labels} series={list.map((c, i) => ({ name: c.name, color: c.color, values: values[i], connect: true }))} height={240} decimals={2} />
      </Box>
    );
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        {chart("neo", "네오클라우드·오라클 부도거리 (σ, 낮을수록 위험)")}
        {chart("big", "빅테크 4사 부도거리 (σ, 낮을수록 위험)")}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-sm tabular-nums">
          <thead className="text-xs text-zinc-500">
            <tr className="border-b border-zinc-200 dark:border-zinc-800">
              <th className="py-1 text-left font-normal">회사</th>
              <th className="py-1 pl-3 text-right font-normal">부도거리</th>
              <th className="py-1 pl-3 text-right font-normal">1개월 전</th>
              <th className="py-1 pl-3 text-right font-normal">3개월 전</th>
              <th className="py-1 pl-3 text-right font-normal">1년 부도확률</th>
              <th className="py-1 pl-3 text-right font-normal">환산 스프레드(참고)</th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => {
              const h = c.dd!.history;
              const pd = c.pd?.history.at(-1)?.value;
              return (
                <tr key={c.t} className="border-b border-zinc-100 dark:border-zinc-900">
                  <td className="py-1.5">
                    <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: c.color }} />
                    {c.name} <span className="text-xs text-zinc-500">{c.t}</span>
                  </td>
                  <td className="py-1.5 pl-3 text-right font-medium">{num(h.at(-1)!.value, 2)}</td>
                  <td className="py-1.5 pl-3 text-right text-zinc-500">{num(valueBefore(h, 30)?.value, 2)}</td>
                  <td className="py-1.5 pl-3 text-right text-zinc-500">{num(valueBefore(h, 91)?.value, 2)}</td>
                  <td className="py-1.5 pl-3 text-right">{pdText(pd)}</td>
                  <td className="py-1.5 pl-3 text-right text-zinc-500">{pd == null ? "-" : `${num(pd * 0.6 * 100, 0)}bp`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------- 보도된 CDS ----------

export function CdsNewsSection() {
  const { labels, values } = union(CDS_NEWS.map((c) => c.points.map((p) => ({ date: p.date, value: p.bp }))));
  return (
    <div className="space-y-4">
      <Box title="5년 CDS 프리미엄 (bp, 보도된 값)" date={labels.at(-1) && md(labels.at(-1)!)}>
        <LineChart labels={labels} series={CDS_NEWS.map((c, i) => ({ name: c.name, color: c.color, values: values[i], connect: true, dots: true }))} height={260} decimals={0} />
      </Box>
      <div className="grid gap-3 md:grid-cols-2">
        {CDS_NEWS.map((c) => {
          const last = c.points.at(-1)!;
          return (
            <details key={c.id} className="rounded-md border border-zinc-200 p-3 text-sm dark:border-zinc-800">
              <summary className="cursor-pointer">
                <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: c.color }} />
                <b>{c.name}</b> <span className="text-xs text-zinc-500">{c.desc}</span>
                <span className="ml-2 tabular-nums">{num(last.bp, 0)}bp</span>
                <span className="ml-1 text-xs text-zinc-500">({md(last.date)})</span>
              </summary>
              <ul className="mt-2 space-y-1 text-xs">
                {[...c.points].reverse().map((p) => (
                  <li key={p.date + p.bp} className="tabular-nums">
                    {p.date} · <b>{num(p.bp, 1)}bp</b> ·{" "}
                    <a href={p.url} target="_blank" rel="noreferrer" className="underline decoration-dotted">
                      {p.src}
                    </a>
                    {p.note && <span className="text-zinc-500"> ({p.note})</span>}
                  </li>
                ))}
              </ul>
            </details>
          );
        })}
      </div>
    </div>
  );
}

// ---------- 회사채 수익률(프랑크푸르트 시세) ----------

const BONDS = [
  { key: "CRWV31", name: "코어위브 9% 2031" },
  { key: "ORCL32", name: "오라클 2032" },
  { key: "ORCL35", name: "오라클 2035" },
];

export function BondYieldCards({ rows }: { rows: MacroRow[] }) {
  const items = BONDS.map((b, i) => ({ ...b, color: COLORS[i], y: find(rows, `AI:BOND:${b.key}`), s: find(rows, `AI:BONDSPR:${b.key}`) })).filter((b) => b.y && b.y.history.length);
  if (!items.length) return <Empty>회사채 수익률 데이터 없음. 다음 전체 수집(회사채 수익률) 때부터 쌓임.</Empty>;
  const ys = union(items.map((b) => b.y!.history));
  const withS = items.filter((b) => b.s && b.s.history.length);
  const ss = union(withS.map((b) => b.s!.history));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
        {items.map((b) => (
          <span key={b.key}>
            <span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: b.color }} />
            {b.name} <b>{num(b.y!.history.at(-1)!.value, 2)}%</b>
            {b.s?.history.length ? <span className="text-xs text-zinc-500"> ({b.s.name.split(" ").slice(-2).join(" ")} {num(b.s.history.at(-1)!.value, 0)}bp)</span> : null}
          </span>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Box title="만기수익률 (%)" date={ys.labels.at(-1) && md(ys.labels.at(-1)!)}>
          <LineChart labels={ys.labels} series={items.map((b, i) => ({ name: b.name, color: b.color, values: ys.values[i], connect: true, dots: ys.labels.length <= 60 }))} height={220} decimals={2} />
        </Box>
        {withS.length > 0 && (
          <Box title="미 국채 대비 스프레드 (bp)" date={ss.labels.at(-1) && md(ss.labels.at(-1)!)}>
            <LineChart labels={ss.labels} series={withS.map((b, i) => ({ name: b.name, color: b.color, values: ss.values[i], connect: true, dots: ss.labels.length <= 60 }))} height={220} decimals={0} />
          </Box>
        )}
      </div>
    </div>
  );
}
