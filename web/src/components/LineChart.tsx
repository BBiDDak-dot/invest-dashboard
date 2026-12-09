"use client";

import { useEffect, useRef, useState } from "react";
import { SeriesLegend, useSeriesFilter } from "./SeriesLegend";

export type ChartSeries = { name: string; color: string; values: (number | null)[]; dashed?: boolean; dots?: boolean; connect?: boolean }; // connect: 빈 값(null)을 건너뛰고 선을 이음 (분기 전망 등)

type Props = {
  labels: string[];
  series: ChartSeries[];
  height?: number;
  decimals?: number; // 서버 컴포넌트에서 함수를 넘길 수 없어 소수 자릿수만 받음
  domain?: [number, number]; // y축 범위 고정 (예: 공포탐욕지수 0~100)
  onHoverIndex?: (i: number) => void; // 가리키거나 탭한 시점(클라이언트 컴포넌트에서만 넘김)
  onPick?: (i: number, pointerType: string) => void; // 클릭/탭한 시점
  tipNote?: (seriesName: string, i: number, value: number) => string | null; // 툴팁 값 옆 보조 표시(예: PBR 배수)
};

const PAD = { top: 8, right: 8, bottom: 22, left: 56 };

// 보기 좋은 눈금 간격 (1, 2, 5 × 10^n)
function ticks(min: number, max: number, count = 4) {
  const raw = (max - min) / count || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out = [];
  const end = Math.ceil(max / step) * step;
  for (let v = Math.floor(min / step) * step; v <= end + step * 0.001; v += step) out.push(Math.round(v / step) * step);
  return out;
}

// 단일 y축 선 그래프. 마우스를 올리면 해당 시점의 값을 보여줌.
export function LineChart({ labels, series: allSeries, height = 200, decimals = 1, domain, onHoverIndex, onPick, tipNote }: Props) {
  const format = (v: number) => v.toLocaleString("ko-KR", { maximumFractionDigits: decimals });
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0); // 실제 폭을 잰 뒤에 그림 (휴대폰에서 화면 밖으로 넘치지 않게)
  const [hover, setHover] = useState<number | null>(null);
  const filter = useSeriesFilter(allSeries.map((s) => s.name)); // 범례를 눌러 계열 골라 보기
  const series = allSeries.filter((s) => filter.isOn(s.name)); // 축 범위도 보이는 계열로만 계산

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const values = (list: ChartSeries[]) => list.flatMap((s) => s.values.filter((v): v is number => v != null));
  if (labels.length < 2 || values(allSeries).length === 0) {
    return <p className="py-6 text-center text-sm text-zinc-500">데이터 없음</p>;
  }
  const shown = values(series);
  const all = shown.length ? shown : values(allSeries); // 고른 계열에 값이 없어도 축은 유지

  const yt = domain ? ticks(domain[0], domain[1]) : ticks(Math.min(...all), Math.max(...all));
  const lo = Math.min(yt[0], ...all);
  const hi = Math.max(yt.at(-1)!, ...all);
  const w = width - PAD.left - PAD.right;
  const h = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (i / (labels.length - 1)) * w;
  const y = (v: number) => PAD.top + h - ((v - lo) / (hi - lo || 1)) * h;

  const path = (values: (number | null)[], connect = false) =>
    values.reduce((d, v, i) => (v == null ? d : `${d}${d && (connect || values[i - 1] != null) ? "L" : "M"}${x(i)},${y(v)}`), "");

  // x축 글자는 최대 5개, 좁은 화면(휴대폰)에선 글자끼리 겹치지 않게 약 64px마다 하나
  const labelCount = Math.min(labels.length <= 8 ? labels.length : 5, Math.max(2, Math.floor(w / 64)));
  const xLabelIdx = Array.from(new Set(Array.from({ length: labelCount }, (_, k) => Math.round(((labels.length - 1) * k) / (labelCount - 1)))));

  function indexAt(e: React.PointerEvent<SVGRectElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - rect.left) / rect.width) * (labels.length - 1));
    return Math.min(labels.length - 1, Math.max(0, i));
  }
  function onMove(e: React.PointerEvent<SVGRectElement>) {
    const i = indexAt(e);
    setHover(i);
    onHoverIndex?.(i);
  }

  return (
    <div ref={ref} className="relative w-full min-w-0">
      {allSeries.length >= 2 && <SeriesLegend items={allSeries} filter={filter} />}
      {width === 0 ? (
        <div style={{ height }} />
      ) : (
        <svg width={width} height={height} className="block overflow-visible">
          {yt.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--chart-zero)" : "var(--chart-grid)"} />
              <text x={PAD.left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-zinc-500 text-[10px] tabular-nums">
                {format(t)}
              </text>
            </g>
          ))}
          {xLabelIdx.map((i) => (
            <text
              key={i}
              x={x(i)}
              y={height - 6}
              textAnchor={i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle"}
              className="fill-zinc-500 text-[10px]"
            >
              {/* 날짜는 축에 연-월만 표시 (툴팁은 전체 날짜) */}
              {/^\d{4}-\d{2}-\d{2}$/.test(labels[i]) ? labels[i].slice(0, 7) : labels[i]}
            </text>
          ))}
          {series.map((s) => (
            <g key={s.name}>
              <path
                d={path(s.values, s.connect)}
                fill="none"
                stroke={s.color}
                strokeWidth={s.dashed ? 1.5 : 2}
                strokeDasharray={s.dashed ? "5 4" : undefined}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {/* 점선은 값이 띄엄띄엄 있을 수 있어 점도 찍음 */}
              {s.dots && s.values.map((v, i) => (v == null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={1.8} fill={s.color} />))}
            </g>
          ))}
          {hover != null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + h} stroke="var(--chart-zero)" strokeDasharray="3 3" />
              {series.map((s) =>
                s.values[hover] == null ? null : (
                  <circle key={s.name} cx={x(hover)} cy={y(s.values[hover]!)} r={4} fill={s.color} stroke="var(--background)" strokeWidth={2} />
                ),
              )}
            </g>
          )}
          <rect
            x={PAD.left}
            y={PAD.top}
            width={w}
            height={h}
            fill="transparent"
            onPointerMove={onMove}
            onPointerDown={onMove}
            onPointerLeave={() => setHover(null)}
            onPointerUp={onPick ? (e) => onPick(indexAt(e), e.pointerType) : undefined}
            style={onPick ? { cursor: "pointer" } : undefined}
          />
        </svg>
      )}
      {hover != null && (
        <div
          className="pointer-events-none absolute top-6 z-10 rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-xs shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
          style={x(hover) > width / 2 ? { right: width - x(hover) + 8 } : { left: x(hover) + 8 }}
        >
          <div className="mb-0.5 text-zinc-500">{labels[hover]}</div>
          {series.map((s) => (
            <div key={s.name} className="flex items-center gap-1.5 tabular-nums text-zinc-900 dark:text-zinc-100">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
              {allSeries.length >= 2 && <span className="text-zinc-500">{s.name}</span>}
              {s.values[hover] == null ? "-" : format(s.values[hover]!)}
              {tipNote && s.values[hover] != null && (() => {
                const note = tipNote(s.name, hover, s.values[hover]!);
                return note ? <span className="text-zinc-500">({note})</span> : null;
              })()}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
