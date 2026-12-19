"use client";

import { useEffect, useRef, useState } from "react";
import { noteImageUrl, prepareNoteImage, saveWeeklyNote, searchSecurities } from "@/app/actions";
import type { Security } from "@/lib/db";
import type { NoteBlock, NoteReview, NoteTarget } from "@/lib/notes";
import { ReviewPanel } from "./ReviewPanel";

const newId = () => Math.random().toString(36).slice(2, 10);

type Props = {
  id: number;
  initialTitle: string;
  initialBlocks: NoteBlock[];
  initialTargets: NoteTarget[];
  initialUrls: Record<string, string>;
  current: Record<string, number | null>; // 종목별 현재 비중(%), CASH 포함
  review: NoteReview | null;
};

// 노션처럼 블록(제목·글·사진)을 쌓아 쓰는 주간 노트. 고칠 때마다 1.5초 뒤 자동 저장
export function NoteEditor({ id, initialTitle, initialBlocks, initialTargets, initialUrls, current, review }: Props) {
  const [title, setTitle] = useState(initialTitle);
  const [blocks, setBlocks] = useState(initialBlocks);
  const [targets, setTargets] = useState(initialTargets);
  const [urls, setUrls] = useState(initialUrls);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const focused = useRef<string | null>(null);
  const saved = useRef(JSON.stringify({ title: initialTitle, blocks: initialBlocks, targets: initialTargets }));
  const fileInput = useRef<HTMLInputElement>(null);

  const latest = useRef({ title, blocks, targets });
  useEffect(() => {
    latest.current = { title, blocks, targets };
  }, [title, blocks, targets]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function saveNow() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const body = latest.current;
    const r = await saveWeeklyNote(id, body).catch((e: Error) => ({ error: e.message }));
    if (!r?.error) saved.current = JSON.stringify(body);
    setStatus(r?.error ? { text: r.error, error: true } : { text: "저장됨" });
    return !r?.error;
  }

  useEffect(() => {
    // 처음 열었을 때나 저장된 내용과 같으면 저장하지 않음
    if (JSON.stringify({ title, blocks, targets }) === saved.current) return;
    setStatus({ text: "저장 대기…" });
    timer.current = setTimeout(saveNow, 1500);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, blocks, targets]);

  // AI 리뷰 전에 저장 안 된 내용을 바로 저장
  const flush = async () => (timer.current || status?.error ? saveNow() : true);

  // 페이지를 떠나기 전 저장 안 된 내용이 있으면 경고
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (status?.text === "저장 대기…") e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [status]);

  function insertAfter(afterId: string | null, items: NoteBlock[]) {
    setBlocks((prev) => {
      const i = afterId ? prev.findIndex((b) => b.id === afterId) : -1;
      const at = i < 0 ? prev.length : i + 1;
      return [...prev.slice(0, at), ...items, ...prev.slice(at)];
    });
  }

  const patch = (bid: string, p: Partial<NoteBlock>) => setBlocks((prev) => prev.map((b) => (b.id === bid ? ({ ...b, ...p } as NoteBlock) : b)));
  const move = (bid: string, d: -1 | 1) =>
    setBlocks((prev) => {
      const i = prev.findIndex((b) => b.id === bid);
      const j = i + d;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const drop = (bid: string) => setBlocks((prev) => prev.filter((b) => b.id !== bid));

  async function uploadImages(files: File[]) {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return;
    const after = focused.current;
    setStatus({ text: `사진 ${imgs.length}장 올리는 중…` });
    try {
      const added: NoteBlock[] = [];
      for (const f of imgs) {
        if (f.size > 20 * 1024 * 1024) throw new Error(`사진은 20MB까지 (${f.name})`);
        const prep = await prepareNoteImage(id, f.type);
        if (!prep.url || !prep.path) throw new Error(prep.error ?? "업로드 준비 실패");
        const res = await fetch(prep.url, { method: "PUT", headers: { "Content-Type": f.type }, body: f });
        if (!res.ok) throw new Error(`사진 업로드 실패 (${res.status})`);
        const view = await noteImageUrl(prep.path);
        setUrls((u) => ({ ...u, [prep.path!]: view }));
        added.push({ id: newId(), type: "image", path: prep.path, caption: "" });
      }
      insertAfter(after, added);
    } catch (e) {
      setStatus({ text: (e as Error).message, error: true });
    }
  }

  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
    <div
      className={`min-w-0 space-y-6 ${dragging ? "rounded-lg outline-2 outline-dashed outline-zinc-400" : ""}`}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (files.some((f) => f.type.startsWith("image/"))) {
          e.preventDefault();
          uploadImages(files);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        uploadImages(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="flex items-start justify-between gap-4">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full bg-transparent text-xl font-bold outline-none sm:text-2xl"
          placeholder="제목"
        />
        <span className={`shrink-0 pt-2 text-xs ${status?.error ? "text-red-600" : "text-zinc-400"}`}>{status?.text}</span>
      </div>

      <div className="space-y-1">
        {blocks.map((b) => (
          <div key={b.id} className="group relative -ml-8 flex gap-1 pl-8">
            <div className="absolute top-1 left-0 hidden flex-col text-[10px] leading-none text-zinc-400 group-focus-within:flex group-hover:flex">
              <button type="button" title="위로" onClick={() => move(b.id, -1)} className="px-1 py-0.5 hover:text-zinc-700">
                ▲
              </button>
              <button type="button" title="아래로" onClick={() => move(b.id, 1)} className="px-1 py-0.5 hover:text-zinc-700">
                ▼
              </button>
              <button type="button" title="삭제" onClick={() => drop(b.id)} className="px-1 py-0.5 hover:text-red-600">
                ✕
              </button>
            </div>
            <div className="min-w-0 flex-1" onFocus={() => (focused.current = b.id)}>
              {b.type === "heading" && (
                <input
                  value={b.text}
                  onChange={(e) => patch(b.id, { text: e.target.value })}
                  placeholder="제목"
                  className="mt-4 w-full bg-transparent text-lg font-semibold outline-none"
                />
              )}
              {b.type === "text" && <AutoText value={b.text} onChange={(text) => patch(b.id, { text })} />}
              {b.type === "image" && (
                <figure className="my-2">
                  {urls[b.path] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={urls[b.path]} alt={b.caption || "노트 사진"} className="max-h-[640px] max-w-full rounded-md border border-zinc-200 dark:border-zinc-800" />
                  ) : (
                    <div className="rounded-md border border-dashed border-zinc-300 p-6 text-center text-xs text-zinc-400">사진을 불러오지 못함</div>
                  )}
                  <input
                    value={b.caption ?? ""}
                    onChange={(e) => patch(b.id, { caption: e.target.value })}
                    placeholder="사진 설명 (AI가 함께 읽음)"
                    className="mt-1 w-full bg-transparent text-xs text-zinc-500 outline-none"
                  />
                </figure>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <AddButton onClick={() => insertAfter(focused.current, [{ id: newId(), type: "text", text: "" }])}>+ 글</AddButton>
        <AddButton onClick={() => insertAfter(focused.current, [{ id: newId(), type: "heading", text: "" }])}>+ 제목</AddButton>
        <AddButton onClick={() => fileInput.current?.click()}>+ 사진</AddButton>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          className="hidden"
          onChange={(e) => {
            uploadImages(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <span className="text-xs text-zinc-400">사진은 붙여넣기(Ctrl+V)나 끌어놓기도 됨. 새 블록은 마지막으로 누른 블록 아래에 들어감.</span>
      </div>

      <TargetTable targets={targets} setTargets={setTargets} current={current} />
    </div>
    <div className="min-w-0">
      <ReviewPanel id={id} review={review} flush={flush} />
    </div>
    </div>
  );
}

function AddButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded-md border border-zinc-300 px-3 py-1 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800">
      {children}
    </button>
  );
}

// 내용만큼 높이가 늘어나는 글 칸
function AutoText({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      rows={2}
      placeholder="내용 입력…"
      className="w-full resize-none overflow-hidden bg-transparent text-sm leading-relaxed outline-none placeholder:text-zinc-300 dark:placeholder:text-zinc-700"
    />
  );
}

const cell = "px-2 py-1.5 tabular-nums whitespace-nowrap";

function TargetTable({
  targets,
  setTargets,
  current,
}: {
  targets: NoteTarget[];
  setTargets: React.Dispatch<React.SetStateAction<NoteTarget[]>>;
  current: Record<string, number | null>;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Security[]>([]);

  useEffect(() => {
    if (!q.trim()) return;
    const t = setTimeout(() => searchSecurities(q).then(setResults).catch(() => setResults([])), 250);
    return () => clearTimeout(t);
  }, [q]);

  const set = (ticker: string, p: Partial<NoteTarget>) => setTargets((prev) => prev.map((t) => (t.ticker === ticker ? { ...t, ...p } : t)));
  const sum = targets.reduce((s, t) => s + (t.target ?? 0), 0);
  const curSum = targets.reduce((s, t) => s + (current[t.ticker] ?? 0), 0);
  // 목표에 없는 보유 종목도 보여 줌 (목표 0%로 볼 수 있게)
  const missing = Object.entries(current).filter(([k, v]) => v && !targets.some((t) => t.ticker === k));

  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="mb-3 text-sm font-medium text-zinc-500">목표 포트폴리오 비중</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
            <tr>
              <th className="px-2 py-1.5 text-left font-normal">종목</th>
              <th className="px-2 py-1.5 text-right font-normal">현재</th>
              <th className="px-2 py-1.5 text-right font-normal">목표</th>
              <th className="px-2 py-1.5 text-right font-normal">차이</th>
              <th className="px-2 py-1.5 text-left font-normal">메모</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {targets.map((t) => {
              const cur = current[t.ticker] ?? null;
              const diff = t.target != null ? t.target - (cur ?? 0) : null;
              return (
                <tr key={t.ticker} className="border-b border-zinc-100 dark:border-zinc-900">
                  <td className={cell}>
                    {t.name} {t.market !== "CASH" && <span className="text-xs text-zinc-400">{t.ticker}</span>}
                  </td>
                  <td className={`${cell} text-right text-zinc-500`}>{cur != null ? `${cur.toFixed(1)}%` : "-"}</td>
                  <td className={`${cell} text-right`}>
                    <input
                      type="number"
                      step="0.5"
                      value={t.target ?? ""}
                      onChange={(e) => set(t.ticker, { target: e.target.value === "" ? null : Number(e.target.value) })}
                      className="w-16 rounded border border-zinc-300 bg-transparent px-1 py-0.5 text-right dark:border-zinc-700"
                    />
                    %
                  </td>
                  <td className={`${cell} text-right ${diff ? (diff > 0 ? "text-red-600" : "text-blue-600") : "text-zinc-400"}`}>
                    {diff != null ? `${diff > 0 ? "+" : ""}${diff.toFixed(1)}%p` : "-"}
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      value={t.memo ?? ""}
                      onChange={(e) => set(t.ticker, { memo: e.target.value })}
                      placeholder="이유"
                      className="w-full min-w-40 bg-transparent text-xs outline-none"
                    />
                  </td>
                  <td className="px-2 py-1.5 text-right">
                    <button type="button" title="빼기" onClick={() => setTargets((p) => p.filter((x) => x.ticker !== t.ticker))} className="text-xs text-zinc-400 hover:text-red-600">
                      ✕
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="text-xs">
              <td className={cell}>합계</td>
              <td className={`${cell} text-right text-zinc-500`}>{curSum.toFixed(1)}%</td>
              <td className={`${cell} text-right ${Math.abs(sum - 100) > 0.05 ? "text-amber-600" : ""}`}>{sum.toFixed(1)}%</td>
              <td colSpan={3} className="px-2 text-zinc-400">
                {Math.abs(sum - 100) > 0.05 && "목표 합계가 100%가 아님"}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {missing.length > 0 && (
        <p className="mt-2 text-xs text-zinc-500">
          목표에 없는 보유 종목:{" "}
          {missing.map(([k, v]) => (
            <span key={k} className="mr-2">
              {k} {v?.toFixed(1)}%
            </span>
          ))}
        </p>
      )}
      <div className="relative mt-3">
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            if (!e.target.value.trim()) setResults([]);
          }}
          placeholder="편입할 종목 검색해서 추가 (예: 한미반도체, NVDA)"
          className="w-full rounded-md border border-zinc-300 bg-transparent px-3 py-1.5 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700"
        />
        {results.length > 0 && (
          <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-md border border-zinc-200 bg-white text-sm shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
            {results.map((s) => (
              <li key={s.ticker}>
                <button
                  type="button"
                  onClick={() => {
                    if (!targets.some((t) => t.ticker === s.ticker)) {
                      const cashAt = targets.findIndex((t) => t.ticker === "CASH");
                      const row: NoteTarget = { ticker: s.ticker, name: s.name, market: s.market, target: null };
                      setTargets((p) => (cashAt < 0 ? [...p, row] : [...p.slice(0, cashAt), row, ...p.slice(cashAt)]));
                    }
                    setQ("");
                    setResults([]);
                  }}
                  className="flex w-full justify-between px-3 py-1.5 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <span>
                    {s.name} <span className="text-zinc-400">{s.ticker}</span>
                  </span>
                  <span className="text-xs text-zinc-500">추가</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
