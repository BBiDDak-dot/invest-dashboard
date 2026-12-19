"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { runNoteReviewFinal, runNoteReviewStep } from "@/app/actions";
import { ReportMarkdown } from "@/components/ReportMarkdown";
import type { NoteReview } from "@/lib/notes";

const TABS = [
  { key: "final", label: "최종 리뷰", who: "Claude" },
  { key: "ideas", label: "신규 종목 후보", who: "Claude·웹 검색" },
  { key: "brief", label: "자료 판독", who: "Gemini" },
  { key: "draftBrief", label: "주말 자동 판독", who: "Gemini" },
] as const;
type Key = (typeof TABS)[number]["key"];

// 1·2단계(Gemini 판독, Claude 웹 검색 종목 발굴)를 동시에 돌리고, 둘의 결과를 받아 3단계(Claude)가 최종 리뷰를 씀
export function ReviewPanel({ id, review, flush }: { id: number; review: NoteReview | null; flush: () => Promise<boolean> }) {
  const router = useRouter();
  const [tab, setTab] = useState<Key>(review?.final || !review?.draftBrief ? "final" : "draftBrief");
  const [steps, setSteps] = useState<Record<"brief" | "ideas" | "final", "wait" | "run" | "done" | "fail"> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = steps != null && Object.values(steps).some((s) => s === "run" || s === "wait");

  async function run() {
    setError(null);
    if (!(await flush())) return setError("노트 저장에 실패해서 리뷰를 시작하지 않음");
    setSteps({ brief: "run", ideas: "run", final: "wait" });
    // 서버 시간 제한으로 끊기면 응답 대신 예외가 남
    const call = (step: "brief" | "ideas") =>
      runNoteReviewStep(id, step)
        .catch(() => ({ error: "시간 초과 또는 연결 끊김 (서버 5분 제한)" }) as { text?: string; error?: string })
        .then((r) => {
          setSteps((s) => s && { ...s, [step]: r.text ? "done" : "fail" });
          return r;
        });
    const [brief, ideas] = await Promise.all([call("brief"), call("ideas")]);
    const errors: Record<string, string> = {};
    if (brief.error) errors.brief = brief.error;
    if (ideas.error) errors.ideas = ideas.error;
    setSteps((s) => s && { ...s, final: "run" });
    const fin = await runNoteReviewFinal(id, brief.text ?? null, ideas.text ?? null, errors).catch(() => ({ error: "최종 리뷰 시간 초과 또는 연결 끊김" }));
    setSteps((s) => s && { ...s, final: fin.error ? "fail" : "done" });
    if (fin.error) setError(fin.error);
    router.refresh();
  }

  const text = review?.[tab];
  const err = tab === "draftBrief" ? review?.draftError : review?.errors?.[tab];
  const tabs = TABS.filter((t) => t.key !== "draftBrief" || review?.draftBrief);
  const hasReview = review?.final || review?.brief || review?.ideas || review?.errors;
  const mark = { wait: "○", run: "…", done: "✓", fail: "✕" };

  return (
    <section className="rounded-lg border border-zinc-200 p-4 xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto dark:border-zinc-800">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-zinc-500">AI 리서치센터 리뷰</h2>
        <button
          type="button"
          onClick={run}
          disabled={busy}
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {busy ? "리뷰 받는 중…" : hasReview ? "리뷰 다시 받기" : "AI 리뷰 받기"}
        </button>
      </div>
      {steps && (
        <ul className="mb-3 space-y-0.5 text-xs text-zinc-500">
          <li>{mark[steps.brief]} 자료 판독 — Gemini (사진·사이트 데이터)</li>
          <li>{mark[steps.ideas]} 신규 종목 발굴 — Claude (웹 검색, 2~4분)</li>
          <li>{mark[steps.final]} 최종 리뷰 — Claude</li>
        </ul>
      )}
      {error && <p className="mb-3 text-xs text-red-600">{error}</p>}
      {review?.draftAt && (
        <p className="mb-3 text-xs text-zinc-500">
          🤖 토요일 자동 초안을 노트에 채움 ({new Date(review.draftAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}). 고친 뒤 리뷰를 받으면 됨.
        </p>
      )}
      {review?.draftError && !review.draftAt && <p className="mb-3 text-xs text-red-600">자동 초안 실패: {review.draftError}</p>}
      {!hasReview && !review?.draftBrief ? (
        <p className="text-sm text-zinc-500">
          노트를 다 쓰고 버튼을 누르면 Gemini가 사진과 사이트 데이터를 읽고, Claude가 웹을 검색해 신규 후보를 고른 뒤, 둘을 종합해 전략·목표 비중을 검토함. 전체 3~6분.
        </p>
      ) : (
        <>
          <div className="mb-3 flex gap-1 overflow-x-auto border-b border-zinc-200 text-sm dark:border-zinc-800">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`-mb-px border-b-2 px-2 py-1.5 whitespace-nowrap sm:px-3 ${tab === t.key ? "border-zinc-900 font-medium dark:border-zinc-100" : "border-transparent text-zinc-500"}`}
              >
                {t.label} <span className="text-xs text-zinc-400">{t.who}</span>
              </button>
            ))}
          </div>
          {text ? (
            <article className="report-md">
              <ReportMarkdown text={text} />
            </article>
          ) : (
            <p className="text-sm text-red-600">{err ?? "결과 없음"}</p>
          )}
          <p className="mt-4 text-xs text-zinc-400">
            {review?.at && new Date(review.at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} · {tab === "draftBrief" ? "Gemini" : review?.models?.[tab]}
          </p>
        </>
      )}
    </section>
  );
}
