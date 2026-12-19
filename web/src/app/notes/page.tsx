import Link from "next/link";
import { Card, Empty } from "@/components/Card";
import { SetupNotice } from "@/components/SetupNotice";
import { getNotes } from "@/lib/notes";
import { NewNoteButton } from "./NewNoteButton";

export default async function NotesPage() {
  const { rows, missing } = await getNotes();
  return (
    <>
      <SetupNotice />
      {missing && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          주간 노트 테이블이 아직 없음. Supabase SQL Editor에서 024_weekly_notes.sql을 한 번 실행해야 함.
        </div>
      )}
      <Card title="주간 투자 노트">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <NewNoteButton />
          <span className="text-xs text-zinc-500">
            매주 토요일 07시에 AI가 한 주 데이터를 보고 이번 주 노트 초안을 채워 둠(텔레그램 알림). 읽고 고친 뒤 AI 리뷰를 받음. 자료 판독 Gemini · 종목 발굴(웹 검색)·최종 리뷰 Claude. 리뷰에는{" "}
            <Link href="/research" className="underline">
              주간 종목 전수 스캔·이벤트 딥다이브
            </Link>{" "}
            결과도 들어감.
          </span>
        </div>
        {rows.length === 0 ? (
          <Empty>아직 쓴 노트가 없음.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-900">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                <Link href={`/notes/${r.id}`} className="hover:underline">
                  <span className="mr-2 text-zinc-400 tabular-nums">{r.week_start}</span>
                  {r.title}
                </Link>
                <span className={`shrink-0 text-xs ${r.review?.final ? "text-emerald-600" : "text-zinc-400"}`}>
                  {r.review?.draftAt && "🤖 초안 · "}
                  {r.review?.final ? "리뷰 완료" : "리뷰 전"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
