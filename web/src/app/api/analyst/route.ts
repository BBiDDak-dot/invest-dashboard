import { answer, createChat, getMessages, MODES, saveMessage, type Mode, type StreamEvent } from "@/lib/analyst";
import { aiError } from "@/lib/noteReview";

// 질문 하나에 도구 왕복이 여러 번 있을 수 있어 넉넉히
export const maxDuration = 300;

// 로그인(SITE_PASSWORD)은 proxy가 모든 경로에서 확인함
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { chatId?: string | null; message?: string; mode?: string } | null;
  const message = body?.message?.trim();
  if (!message) return Response.json({ error: "질문이 비어 있음" }, { status: 400 });
  if (message.length > 4000) return Response.json({ error: "질문이 너무 김 (4000자 이내)" }, { status: 400 });
  const mode: Mode = body?.mode && body.mode in MODES ? (body.mode as Mode) : "standard";

  let chatId = body?.chatId && /^[0-9a-f-]{36}$/.test(body.chatId) ? body.chatId : null;
  const prev = chatId ? await getMessages(chatId) : [];
  if (!chatId) chatId = await createChat(message.replace(/\s+/g, " "));
  if (chatId) await saveMessage(chatId, "user", message, { mode });
  // 최근 20개 메시지만 맥락으로 (오류로 끝난 빈 답은 뺌)
  const history = [...prev.filter((m) => m.content.trim()).slice(-20).map((m) => ({ role: m.role, content: m.content })), { role: "user" as const, content: message }];

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: StreamEvent) => controller.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      send({ t: "chat", id: chatId });
      const gen = answer(history, mode);
      let text = "";
      try {
        for (;;) {
          const r = await gen.next();
          if (r.done) {
            text = r.value.text;
            if (chatId) await saveMessage(chatId, "assistant", text, r.value.meta);
            send({ t: "done", meta: r.value.meta });
            break;
          }
          if (r.value.t === "text") text += r.value.d;
          if (r.value.t === "reset") text = r.value.text;
          send(r.value);
        }
      } catch (e) {
        const msg = aiError(e);
        if (chatId) await saveMessage(chatId, "assistant", text, { mode, error: msg }).catch(() => {});
        send({ t: "error", message: msg });
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
