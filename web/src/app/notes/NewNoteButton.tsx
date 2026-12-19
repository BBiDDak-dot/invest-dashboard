"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createWeeklyNote } from "@/app/actions";

export function NewNoteButton() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await createWeeklyNote();
            if (r.id) router.push(`/notes/${r.id}`);
            else setError(r.error ?? "만들기 실패");
          })
        }
        className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
      >
        {pending ? "여는 중…" : "이번 주 노트 쓰기"}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </>
  );
}
