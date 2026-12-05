"use client";

import { useEffect, useRef, useState } from "react";
import { SeriesLegend, useSeriesFilter } from "./SeriesLegend";

type Series = { name: string; color: string; values: number[] };

const PAD = { top: 8, right: 8, bottom: 22, left: 44 };

function ticks(max: number, count = 4) {
  const raw = max / count || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out = [];
  for (let v = 0; v <= Math.ceil(max / step) * step + step * 0.001; v += step) out.push(Math.round(v / step) * step);
  return out;
}

// 누적 막대 (지수 ↔ 점유율 전환). 범례를 눌러 원하는 계열만 볼 수 있음. 점유율은 전체(숨긴 계열 포함) 대비.
export function StackedBarChart({ labels, series, height = 280, decimals = 1 }: { labels: string[]; series: Series[]; height?: number; decimals?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [mode, setMode] = useState<"volume" | "share">("volume");
  const filter = useSeriesFilter(series.map((s) => s.name));

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (labels.length < 2 || !series.length) return <p className="py-6 text-center text-sm text-zinc-500">데이터 없음</p>;

  const totals = labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const val = (s: Series, i: number) => (mode === "share" ? (totals[i] ? ((s.values[i] ?? 0) / totals[i]) * 100 : 0) : s.values[i] ?? 0);
  const shown = series.filter((s) => filter.isOn(s.name));
  const stackTop = labels.map((_, i) => shown.reduce((a, s) => a + val(s, i), 0));
  const yt = mode === "share" && !filter.filtered ? [0, 25, 50, 75, 100] : ticks(Math.max(...stackTop, 0.0001));
  const hi = yt.at(-1)!;
  const w = width - PAD.left - PAD.right;
  const h = height - PAD.top - PAD.bottom;
  const bw = w / labels.length;
  const y = (v: number) => PAD.top + h - (v / hi) * h;
  const fmt = (v: number) => v.toLocaleString("ko-KR", { maximumFractionDigits: decimals });
  const xLabelIdx = Array.from(new Set([0, ...[1, 2, 3].map((k) => Math.round(((labels.length - 1) * k) / 4)), labels.length - 1]));

  function onMove(e: React.PointerEvent<SVGRectElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    setHover(Math.min(labels.length - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * labels.length))));
  }

  const toggle = (
    <div className="ml-auto flex overflow-hidden rounded border border-zinc-200 dark:border-zinc-700">
      {(["volume", "share"] as const).map((m) => (
        <button
          key={m}
          type="button"
          onClick={() => setMode(m)}
          className={`px-2 py-0.5 ${mode === m ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
        >
          {m === "volume" ? "사용량" : "점유율"}
        </button>
      ))}
    </div>
  );

  return (
    <div ref={ref} className="relative w-full min-w-0">
      <SeriesLegend items={series.map((s) => ({ name: s.name, color: s.color, shape: "square" }))} filter={filter}>
        {toggle}
      </SeriesLegend>
      {width === 0 ? (
        <div style={{ height }} />
      ) : (
        <svg width={width} height={height} className="block overflow-visible">
          {yt.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--chart-zero)" : "var(--chart-grid)"} />
              <text x={PAD.left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-zinc-500 text-[10px] tabular-nums">
                {fmt(t)}{mode === "share" ? "%" : ""}
              </text>
            </g>
          ))}
          {xLabelIdx.map((i) => (
            <text key={i} x={PAD.left + (i + 0.5) * bw} y={height - 6} textAnchor={i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle"} className="fill-zinc-500 text-[10px]">
              {labels[i].slice(0, 7)}
            </text>
          ))}
          {labels.map((_, i) => {
            let base = 0;
            return (
              <g key={i} opacity={hover == null || hover === i ? 1 : 0.55}>
                {shown.map((s) => {
                  const v = val(s, i);
                  const y0 = y(base);
                  base += v;
                  return v > 0 ? <rect key={s.name} x={PAD.left + i * bw + bw * 0.1} width={Math.max(1, bw * 0.8)} y={y(base)} height={Math.max(0, y0 - y(base))} fill={s.color} /> : null;
                })}
              </g>
            );
          })}
          <rect x={PAD.left} y={PAD.top} width={w} height={h} fill="transparent" onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)} />
        </svg>
      )}
      {hover != null && width > 0 && (
        <div
          className="pointer-events-none absolute top-8 z-10 rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-xs shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
          style={PAD.left + hover * bw > width / 2 ? { right: width - PAD.left - hover * bw + 8 } : { left: PAD.left + (hover + 1) * bw + 8 }}
        >
          <div className="mb-0.5 text-zinc-500">{labels[hover]}까지 1주 · 합계 {fmt(mode === "share" ? stackTop[hover] : totals[hover])}{mode === "share" ? "%" : ""}</div>
          {[...shown].reverse().map((s) => (
            <div key={s.name} className="flex items-center gap-1.5 tabular-nums text-zinc-900 dark:text-zinc-100">
              <span className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />
              <span className="text-zinc-500">{s.name}</span>
              {fmt(val(s, hover))}{mode === "share" ? "%" : ""}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
