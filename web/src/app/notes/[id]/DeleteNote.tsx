"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { deleteWeeklyNote } from "@/app/actions";

// 두 번 눌러야 지워짐 (브라우저 확인창 대신)
export function DeleteNote({ id }: { id: number }) {
  const router = useRouter();
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (!armed) return setArmed(true);
        const r = await deleteWeeklyNote(id);
        if (!r?.error) router.push("/notes");
      }}
      onBlur={() => setArmed(false)}
      className={`text-xs ${armed ? "text-red-600" : "text-zinc-400 hover:text-red-600"}`}
    >
      {armed ? "한 번 더 누르면 삭제" : "노트 삭제"}
    </button>
  );
}
