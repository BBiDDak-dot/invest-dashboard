"use client";

import { useState } from "react";

// 여러 계열 차트에서 원하는 계열만 골라 보기.
// 전체가 보일 때 누르면 그 계열만 남기고, 그다음부터는 누를 때마다 켜고 끔. "전체"로 되돌림.
export function useSeriesFilter(names: string[]) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const isOn = (name: string) => !hidden.has(name);
  function toggle(name: string) {
    setHidden((prev) => {
      if (prev.size === 0 || names.every((n) => !prev.has(n))) return new Set(names.filter((n) => n !== name)); // 처음 누름 = 이것만
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else if (names.filter((n) => !next.has(n)).length > 1) next.add(name); // 마지막 하나는 끄지 않음
      return next;
    });
  }
  const filtered = names.some((n) => hidden.has(n));
  return { isOn, toggle, reset: () => setHidden(new Set()), filtered };
}

type Item = { name: string; color: string; dashed?: boolean; shape?: "line" | "dot" | "square" };

export function SeriesLegend({
  items,
  filter,
  children,
}: {
  items: Item[];
  filter: ReturnType<typeof useSeriesFilter>;
  children?: React.ReactNode; // 오른쪽에 붙일 다른 버튼 (예: 로그/일반)
}) {
  return (
    <div className="mb-1 flex flex-wrap items-center gap-x-1 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
      {items.map((s) => {
        const on = filter.isOn(s.name);
        return (
          <button
            key={s.name}
            type="button"
            onClick={() => filter.toggle(s.name)}
            aria-pressed={on}
            title={on ? "눌러서 이 계열만 보기/끄기" : "눌러서 다시 보기"}
            className={`flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 ${on ? "" : "opacity-40 line-through"}`}
          >
            {s.shape === "dot" ? (
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
            ) : s.shape === "square" ? (
              <span className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />
            ) : s.dashed ? (
              <span className="inline-block w-4 border-t-2 border-dashed" style={{ borderColor: s.color }} />
            ) : (
              <span className="inline-block h-0.5 w-4 rounded" style={{ background: s.color }} />
            )}
            {s.name}
          </button>
        );
      })}
      {filter.filtered && (
        <button
          type="button"
          onClick={filter.reset}
          className="rounded border border-zinc-200 px-1.5 py-0.5 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          전체 보기
        </button>
      )}
      {children}
    </div>
  );
}
