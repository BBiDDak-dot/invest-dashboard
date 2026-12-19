import { SetupNotice } from "@/components/SetupNotice";
import { getMessages, listChats, MODES } from "@/lib/analyst";
import { ChatView } from "./ChatView";

export const maxDuration = 300;

export default async function AnalystPage({ searchParams }: PageProps<"/analyst">) {
  const sp = await searchParams;
  const c = typeof sp.c === "string" ? sp.c : null;
  const [{ rows, missing }, messages] = await Promise.all([listChats(), c ? getMessages(c) : Promise.resolve([])]);
  const modes = Object.entries(MODES).map(([key, m]) => ({ key, label: m.label, hint: m.hint }));
  return (
    <>
      <SetupNotice />
      {missing && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          대화 기록 테이블이 아직 없어 답은 되지만 저장되지 않음. Supabase SQL Editor에서 027_analyst_chats.sql을 한 번 실행해야 함.
        </div>
      )}
      {!process.env.ANTHROPIC_API_KEY && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          Vercel 환경변수에 ANTHROPIC_API_KEY가 없음.
        </div>
      )}
      <ChatView key={c ?? "new"} chatId={c} chats={rows} initial={messages} modes={modes} />
    </>
  );
}
