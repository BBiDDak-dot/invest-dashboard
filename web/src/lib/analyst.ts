import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { insert, select, update } from "@/lib/db";
import { kstToday } from "@/lib/format";
import { runTool, toolLabel, toolParams } from "@/lib/analystTools";

// 사이트 안 대화형 애널리스트. 질문마다 Claude가 도구로 Supabase 데이터를 직접 조회해 답함.
// 비용: 모드별로 모델을 나눔 (빠른 답=Haiku, 기본=Sonnet, 심층=Opus+웹 검색)

export type Mode = "quick" | "standard" | "deep";

export const MODES: Record<Mode, { label: string; model: string; effort: "low" | "medium" | "high"; web: boolean; hint: string }> = {
  quick: { label: "빠름", model: process.env.ANALYST_QUICK_MODEL || "claude-haiku-5-5", effort: "low", web: false, hint: "Haiku · 숫자 확인·간단한 질문" },
  standard: { label: "기본", model: process.env.ANALYST_MODEL || "claude-sonnet-5-5", effort: "medium", web: false, hint: "Sonnet · 종목·지표 분석" },
  deep: { label: "심층", model: process.env.ANALYST_DEEP_MODEL || "claude-opus-5-5", effort: "high", web: true, hint: "Opus + 웹 검색 · 중요한 판단" },
};

// 1백만 토큰당 달러 (입력, 출력). 캐시 읽기 0.1배·캐시 쓰기 1.25배, 웹 검색 1천 회당 10달러
const PRICE: [RegExp, number, number][] = [
  [/haiku/, 0.1, 0.5],
  [/sonnet/, 2, 10],
  [/opus-5-5/, 4, 20],
  [/opus/, 5, 25],
];

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; searches: number; cost: number };

function addUsage(acc: Usage, model: string, u: Anthropic.Beta.BetaUsage) {
  const [, pin, pout] = PRICE.find(([re]) => re.test(model)) ?? [null, 4, 20];
  const inp = u.input_tokens ?? 0, out = u.output_tokens ?? 0, cr = u.cache_read_input_tokens ?? 0, cw = u.cache_creation_input_tokens ?? 0;
  const s = u.server_tool_use?.web_search_requests ?? 0;
  acc.input += inp;
  acc.output += out;
  acc.cacheRead += cr;
  acc.cacheWrite += cw;
  acc.searches += s;
  acc.cost += (inp * pin + out * pout + cr * pin * 0.1 + cw * pin * 1.25) / 1e6 + s * 0.01;
}

// ---------- 대화 저장 (027 SQL) ----------

export type Chat = { id: string; title: string; created_at: string; updated_at: string };
export type ChatMeta = { model?: string; mode?: Mode; tools?: string[]; usage?: Usage; error?: string };
export type ChatMessage = { id: number; chat_id: string; role: "user" | "assistant"; content: string; meta: ChatMeta | null; created_at: string };

const missing = (e: unknown) => /PGRST205|42P01|does not exist|Could not find the table/.test(String(e));

export async function listChats(): Promise<{ rows: Chat[]; missing: boolean }> {
  try {
    return { rows: await select<Chat>("analyst_chats", "select=*&order=updated_at.desc&limit=100"), missing: false };
  } catch (e) {
    if (missing(e)) return { rows: [], missing: true };
    throw e;
  }
}

export async function getMessages(chatId: string): Promise<ChatMessage[]> {
  if (!/^[0-9a-f-]{36}$/.test(chatId)) return [];
  try {
    return await select<ChatMessage>("analyst_messages", `select=*&chat_id=eq.${chatId}&order=id`);
  } catch (e) {
    if (missing(e)) return [];
    throw e;
  }
}

// 대화를 만들고 id를 돌려줌. 테이블이 없으면 null (저장 없이 답만 함)
export async function createChat(title: string): Promise<string | null> {
  try {
    const [row] = await insert<Chat>("analyst_chats", { title: title.slice(0, 60) });
    return row.id;
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

export async function saveMessage(chatId: string, role: "user" | "assistant", content: string, meta: ChatMeta | null = null) {
  await insert("analyst_messages", { chat_id: chatId, role, content, meta });
  await update("analyst_chats", `id=eq.${chatId}`, { updated_at: new Date().toISOString() });
}

// ---------- 답변 ----------

const SYSTEM = `너는 "삐딱인베스팅" 사이트 안의 전속 애널리스트임. 사용자는 이 사이트를 만든 개인 투자자 한 명이고, 사이트에는 그가 모아 둔 데이터(관심종목·포트폴리오, 미국 매크로·밸류에이션·심리 지표, 에너지·해운, AI 사이클, 한국 수출, 수급, 실적 스크리닝, 공시, 산업 뉴스, 컨콜 후기, 증권사 리포트 요약, 주간 투자 노트)가 쌓여 있음.

일하는 방식
- 답하기 전에 도구로 필요한 데이터를 직접 조회함. 독립적인 조회는 한 번에 여러 도구를 동시에 부름. 종목 티커를 모르면 find_stock부터.
- 숫자는 도구 결과에 있는 것만 씀. 기억으로 수치를 지어내지 않음. 데이터가 없으면 없다고 말하고, 일반 지식으로 보충할 때는 "일반론"이라고 밝힘.
- 데이터 날짜를 확인하고 오래된 값이면 기준일을 적음.
- 매수·매도 지시가 아니라 판단 재료와 너의 해석을 줌. 다만 질문이 의견을 원하면 근거와 함께 분명하게 말함. 낙관만 말하지 말고 반대 근거·리스크도 짚음.

답하는 방식
- 한국어, 개조식 위주로 간결하게. 문장은 "~음/~함" 체.
- 첫 줄에 결론 한두 문장, 그 아래 근거(데이터 수치 포함), 마지막에 확인할 점이나 리스크.
- 긴 표보다 핵심 숫자. 비교가 필요할 때만 마크다운 표.
- 숫자 흐름(분기 실적, 지표 추이 등 3개 이상)을 보여 주면 이해가 쉬울 때는 차트 블록을 0~2개 넣을 수 있음. 형식은 \`\`\`chart 코드 블록 안에 JSON 한 줄: {"title":"제목","unit":"단위","type":"bar 또는 line","labels":["..."],"series":[{"name":"계열","values":[숫자]}]} (계열 최대 2개, 도구 결과 숫자만).
- 도구 이름이나 조회 과정은 설명하지 않음.`;

export type StreamEvent =
  | { t: "chat"; id: string | null }
  | { t: "tool"; label: string }
  | { t: "text"; d: string }
  | { t: "reset"; text: string }
  | { t: "done"; meta: ChatMeta }
  | { t: "error"; message: string };

const MAX_ROUNDS = 10;

export async function* answer(history: { role: "user" | "assistant"; content: string }[], mode: Mode): AsyncGenerator<StreamEvent, { text: string; meta: ChatMeta }> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY가 Vercel 환경변수에 없음");
  const cfg = MODES[mode];
  const client = new Anthropic({ timeout: 240_000, maxRetries: 2 });
  const tools: Anthropic.Beta.BetaToolUnion[] = [...toolParams()];
  if (cfg.web) tools.push({ type: "web_search_20260318", name: "web_search", max_uses: 5 });
  // 이전 대화는 글만 넘김 (모드가 바뀌어도 같은 기록을 씀)
  const messages: Anthropic.Beta.BetaMessageParam[] = history.map((m) => ({ role: m.role, content: m.content }));
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0, cost: 0 };
  const used: string[] = [];
  let text = "";
  let model = cfg.model;
  const system = `${SYSTEM}\n\n오늘(KST): ${kstToday()}`;
  // Haiku는 서버 쪽 대체 모델이 없음
  const fallback = /haiku/.test(cfg.model) ? {} : { betas: ["server-side-fallback-2026-07-01"] as Anthropic.Beta.AnthropicBeta[], fallbacks: "default" as const };

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const stream = client.beta.messages.stream({
      model: cfg.model,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: cfg.effort },
      // 도구·지시문과 쌓이는 대화를 캐시해 도구 왕복 비용을 줄임
      cache_control: { type: "ephemeral" },
      ...fallback,
      system,
      tools,
      // 마지막 라운드는 도구를 못 부르게 해서 반드시 글로 답이 끝나게 함
      ...(round === MAX_ROUNDS - 1 ? { tool_choice: { type: "none" as const } } : {}),
      messages,
    });
    const start = text.length;
    const queue: string[] = [];
    stream.on("text", (d) => queue.push(d));
    // 글이 오는 대로 내보냄
    const done = stream.finalMessage();
    let finished = false;
    done.then(() => (finished = true), () => (finished = true));
    while (!finished || queue.length) {
      if (queue.length) {
        const d = queue.splice(0).join("");
        text += d;
        yield { t: "text", d };
      } else await new Promise((r) => setTimeout(r, 40));
    }
    const msg = await done;
    model = msg.model;
    addUsage(usage, msg.model, msg.usage);
    if (msg.stop_reason === "refusal") throw new Error("Claude가 응답을 거절함");
    messages.push({ role: "assistant", content: msg.content });

    if (msg.stop_reason === "pause_turn") continue; // 웹 검색 서버 루프가 길어져 멈춤 → 그대로 이어 감
    if (msg.stop_reason !== "tool_use") {
      if (msg.stop_reason === "max_tokens") text += "\n\n_(답이 길어 중간에 끊김)_";
      break;
    }
    // 도구를 부르기 전에 쓴 글(조회 안내 등)은 답에서 뺌
    if (text.length > start) {
      text = text.slice(0, start);
      yield { t: "reset", text };
    }
    const calls = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    for (const c of calls) {
      used.push(c.name);
      yield { t: "tool", label: toolLabel(c.name) };
    }
    const results = await Promise.all(
      calls.map(async (c): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
        try {
          const out = await runTool(c.name, (c.input ?? {}) as Record<string, unknown>);
          return { type: "tool_result", tool_use_id: c.id, content: out.slice(0, 30_000) };
        } catch (e) {
          return { type: "tool_result", tool_use_id: c.id, content: `조회 실패: ${e instanceof Error ? e.message : String(e)}`, is_error: true };
        }
      }),
    );
    // 마지막 라운드 직전에는 마무리 지시를 도구 결과와 같은 user 메시지에 붙임 (API는 messages에 system 역할을 받지 않음)
    const wrapUp: Anthropic.Beta.BetaTextBlockParam[] = round === MAX_ROUNDS - 2 ? [{ type: "text", text: "조회는 여기까지 하고 지금까지 모은 데이터로 답을 마무리할 것." }] : [];
    messages.push({ role: "user", content: [...results, ...wrapUp] });
  }
  return { text: text.trim(), meta: { model, mode, tools: [...new Set(used)], usage } };
}
