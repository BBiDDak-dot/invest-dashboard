"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { ReportMarkdown } from "@/components/ReportMarkdown";
import type { Chat, ChatMessage, ChatMeta, StreamEvent } from "@/lib/analyst";
import { deleteAnalystChat } from "./actions";

type Msg = { role: "user" | "assistant"; content: string; meta?: ChatMeta | null };

const EXAMPLES = [
  "하이닉스 지금 PBR 밴드랑 수급 보면 어때?",
  "내 포트폴리오에서 지금 가장 위험해 보이는 종목은?",
  "요즘 매크로·심리 지표 한 번에 정리해줘",
  "최근 실적 동반 성장 기업 중 반도체 관련은?",
];

const won = (usd: number) => `${Math.round(usd * 1450).toLocaleString()}원`;

export function ChatView({ chatId, chats, initial, modes }: { chatId: string | null; chats: Chat[]; initial: ChatMessage[]; modes: { key: string; label: string; hint: string }[] }) {
  const router = useRouter();
  const [msgs, setMsgs] = useState<Msg[]>(initial.map((m) => ({ role: m.role, content: m.content, meta: m.meta })));
  const [input, setInput] = useState("");
  const [mode, setMode] = useState("standard");
  const [busy, setBusy] = useState(false);
  const [tools, setTools] = useState<string[]>([]);
  const [, startTransition] = useTransition();
  const idRef = useRef<string | null>(chatId);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs.length]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    setBusy(true);
    setTools([]);
    setMsgs((m) => [...m, { role: "user", content: q }, { role: "assistant", content: "" }]);
    const patch = (f: (a: Msg) => Msg) => setMsgs((m) => [...m.slice(0, -1), f(m.at(-1)!)]);
    const isNew = !idRef.current;
    try {
      const res = await fetch("/api/analyst", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: idRef.current, message: q, mode }) });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? `요청 실패 (${res.status})`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop()!;
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line) as StreamEvent;
          if (e.t === "chat") idRef.current = e.id;
          else if (e.t === "tool") setTools((t) => [...t, e.label]);
          else if (e.t === "text") patch((a) => ({ ...a, content: a.content + e.d }));
          else if (e.t === "reset") patch((a) => ({ ...a, content: e.text }));
          else if (e.t === "done") patch((a) => ({ ...a, meta: e.meta }));
          else if (e.t === "error") patch((a) => ({ ...a, meta: { ...a.meta, error: e.message } }));
        }
      }
    } catch (e) {
      // 서버 시간 제한 등으로 연결이 끊긴 경우
      patch((a) => ({ ...a, meta: { ...a.meta, error: e instanceof Error ? e.message : String(e) } }));
    } finally {
      setBusy(false);
      setTools([]);
      if (isNew && idRef.current) router.replace(`/analyst?c=${idRef.current}`, { scroll: false });
      else router.refresh();
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-1 text-sm">
        <Link href="/analyst" className="mb-2 block rounded-md border border-zinc-300 px-3 py-1.5 text-center hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900">
          + 새 대화
        </Link>
        <ul className="max-h-40 space-y-0.5 overflow-y-auto lg:max-h-[70vh]">
          {chats.map((c) => (
            <li key={c.id} className={`group flex items-center gap-1 rounded px-2 py-1 ${c.id === chatId ? "bg-zinc-100 dark:bg-zinc-900" : ""}`}>
              <Link href={`/analyst?c=${c.id}`} className="min-w-0 flex-1 truncate text-zinc-700 hover:underline dark:text-zinc-300" title={c.title}>
                {c.title}
              </Link>
              <button
                className="shrink-0 text-xs text-zinc-400 opacity-0 hover:text-red-600 group-hover:opacity-100"
                title="삭제"
                onClick={() =>
                  startTransition(async () => {
                    await deleteAnalystChat(c.id);
                    if (c.id === chatId) router.replace("/analyst");
                  })
                }
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-col rounded-lg border border-zinc-200 dark:border-zinc-800">
        <div className="min-h-[50vh] flex-1 space-y-5 p-4">
          {msgs.length === 0 && (
            <div className="space-y-3 text-sm text-zinc-500">
              <p>사이트에 쌓인 데이터(포트폴리오·지표·수급·실적·공시·PBR 밴드·리포트·주간 노트)를 Claude가 직접 조회해서 답함.</p>
              <div className="flex flex-wrap gap-2">
                {EXAMPLES.map((ex) => (
                  <button key={ex} onClick={() => send(ex)} className="rounded-full border border-zinc-300 px-3 py-1 text-xs hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900">
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
          {msgs.map((m, i) =>
            m.role === "user" ? (
              <div key={i} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-lg bg-zinc-100 px-3 py-2 text-sm dark:bg-zinc-900">
                {m.content}
              </div>
            ) : (
              <div key={i} className="min-w-0">
                {m.content ? (
                  <article className="report-md">
                    <ReportMarkdown text={m.content} />
                  </article>
                ) : busy && i === msgs.length - 1 ? (
                  <p className="text-sm text-zinc-400">{tools.length ? `${[...new Set(tools)].join(" · ")} 중…` : "생각 중…"}</p>
                ) : null}
                {busy && i === msgs.length - 1 && m.content && tools.length > 0 && <p className="text-xs text-zinc-400">{tools.at(-1)} 중…</p>}
                {m.meta?.error && <p className="mt-1 text-sm text-red-600">오류: {m.meta.error}</p>}
                {m.meta?.usage && (
                  <p className="mt-2 text-xs text-zinc-400">
                    {m.meta.model} · 조회 {m.meta.tools?.length ?? 0}종 · 토큰 입력 {(m.meta.usage.input + m.meta.usage.cacheRead + m.meta.usage.cacheWrite).toLocaleString()} / 출력{" "}
                    {m.meta.usage.output.toLocaleString()}
                    {m.meta.usage.searches ? ` · 웹 검색 ${m.meta.usage.searches}회` : ""} · 약 ${m.meta.usage.cost.toFixed(3)} ({won(m.meta.usage.cost)})
                  </p>
                )}
              </div>
            ),
          )}
          <div ref={endRef} />
        </div>

        <form
          className="sticky bottom-0 space-y-2 border-t border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input);
              }
            }}
            rows={2}
            placeholder="질문 입력 (Enter 보내기, Shift+Enter 줄바꿈)"
            className="w-full resize-none rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700"
          />
          <div className="flex flex-wrap items-center gap-2">
            {modes.map((m) => (
              <button
                type="button"
                key={m.key}
                onClick={() => setMode(m.key)}
                title={m.hint}
                className={`rounded-full border px-3 py-1 text-xs ${mode === m.key ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900" : "border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400"}`}
              >
                {m.label}
              </button>
            ))}
            <span className="text-xs text-zinc-400">{modes.find((m) => m.key === mode)?.hint}</span>
            <button disabled={busy || !input.trim()} className="ml-auto rounded-md bg-zinc-900 px-4 py-1.5 text-sm text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              {busy ? "답하는 중…" : "보내기"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
