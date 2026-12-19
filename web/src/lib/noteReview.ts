import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI, type Part } from "@google/genai";
import { storage } from "@/lib/db";
import type { WeeklyNote } from "@/lib/notes";
import { friendly } from "@/lib/summarize";

// 주간 노트 AI 리뷰: 역할별로 다른 회사의 최상위 모델을 씀 (사용자 결정 2026-12-19)
//  1) 자료 판독 = Gemini 4 Hydrogen (Argon은 유료 전용·12/15부터 Carbon으로 연결, 무료 키는 429) (사진·사이트 데이터)
//  2) 신규 종목 발굴 = Claude Opus 5.5 + 웹 검색 (OpenAI는 사용자 요청으로 뺌)
//  3) 리뷰·최종 의견 = Claude Opus 5.5
export const REVIEW_MODELS = {
  brief: process.env.NOTE_GEMINI_MODEL || "gemini-4-hydrogen",
  ideas: process.env.NOTE_IDEAS_MODEL || "claude-opus-5-5",
  final: process.env.NOTE_CLAUDE_MODEL || "claude-opus-5-5",
};

type Img = { mime: string; b64: string; label: string };

// 노트 사진을 저장소에서 받아 base64로 (모델에 직접 첨부)
export async function noteImages(note: WeeklyNote): Promise<Img[]> {
  const imgs = note.blocks.filter((b) => b.type === "image");
  return Promise.all(
    imgs.map(async (b, i) => {
      const path = (b as { path: string }).path;
      const buf = await storage.download("notes", path);
      const ext = path.split(".").pop();
      const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/jpeg";
      return { mime, b64: Buffer.from(buf).toString("base64"), label: `[사진 ${i + 1}]` };
    }),
  );
}

const COMMON = `너는 개인 투자자 한 명을 위해 일하는 리서치센터의 일원임. 답은 한국어, 개조식 위주로 간결하게, 문장은 "~음/~함" 체로 씀.
근거 없는 추측은 "추정"이라고 밝히고, 숫자는 받은 자료에 있는 것만 씀. 매수·매도 지시가 아니라 판단 재료를 줌.`;

// ---------- 1단계: Gemini 자료 판독 ----------
export async function briefWithGemini(note: string, digest: string, images: Img[]): Promise<string> {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY 없음");
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const system = `${COMMON}
역할: 자료 판독 애널리스트. 투자자의 주간 노트(글·사진)와 사이트에 쌓인 데이터를 읽고, 리뷰어가 쓸 "이번 주 자료 브리프"를 만듦.
출력 형식(마크다운):
## 사진 판독 — 사진마다 [사진 n]: 무엇인지, 읽히는 핵심 수치·추세, 노트에서 이 사진으로 하려는 주장
## 이번 주 데이터 요약 — 매크로·심리·수급·실적·공시·산업 뉴스에서 의미 있는 변화 8~12개 (수치 포함)
## 노트 주장 vs 데이터 — 노트의 주요 주장마다 데이터가 지지/반박/판단 불가 중 무엇인지와 근거
## 보유 종목별 이번 주 이슈 — 해당 데이터가 있는 종목만`;
  const parts: Part[] = [
    { text: `# 투자자 주간 노트\n${note}` },
    ...images.flatMap((im) => [{ text: im.label }, { inlineData: { mimeType: im.mime, data: im.b64 } }]),
    { text: digest },
  ];
  // Argon이 한도·과부하로 실패하면 무료 Flash 계열로 다시 시도
  let last: unknown;
  const plan: [string, number][] = [
    [REVIEW_MODELS.brief, 120_000],
    ["gemini-flash-latest", 80_000],
    ["gemini-flash-lite-latest", 60_000],
  ];
  for (const [model, wait] of plan) {
    try {
      const res = await ai.models.generateContent({
        model,
        contents: [{ role: "user", parts }],
        config: { systemInstruction: system, abortSignal: AbortSignal.timeout(wait) },
      });
      const text = res.text?.trim();
      if (text) return text;
      last = new Error("Gemini 응답이 비어 있음");
    } catch (e) {
      last = e;
    }
  }
  throw friendly(last);
}

// ---------- 2단계: Claude 신규 종목 발굴 (웹 검색) ----------
export async function ideasWithClaude(note: string, holdingsLine: string): Promise<string> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY가 Vercel 환경변수에 없음");
  const client = new Anthropic({ timeout: 280_000, maxRetries: 1 });
  const system = `${COMMON}
역할: 신규 종목 발굴 애널리스트. 투자자의 이번 주 전략에 맞는 새 후보 종목을 웹 검색으로 최신 근거를 찾아 추천함.
- 국내·미국 상장 종목 3~5개. 이미 보유·관심종목인 종목은 빼되, 비중 확대가 특히 맞는 보유 종목이 있으면 끝에 따로 1~2줄.
- 후보마다: ### 종목명 (티커, 시장) / 전략과 맞는 이유 / 최근 근거(실적·수주·가격·업황, 날짜와 수치) / 밸류에이션 한 줄 / 핵심 리스크 / 확인할 지표
- 근거 문장 끝에 출처 링크를 [매체](URL)로 붙임. 최근 3개월 자료 우선.
- 마지막에 "## 전략에 대한 한 줄 의견" — 이 전략으로 놓치기 쉬운 기회 하나.
- 검색 과정 설명 없이 결과만 씀.`;
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: `${note}\n\n# 이미 보유·관심 중인 종목 (추천에서 제외)\n${holdingsLine}` },
  ];
  let container: string | undefined;
  const texts: string[] = [];
  // 웹 검색 서버 루프가 길어지면 pause_turn으로 멈추므로 응답을 그대로 붙여 이어 감 (최대 3번)
  for (let i = 0; i < 4; i++) {
    const stream = client.beta.messages.stream({
      model: REVIEW_MODELS.ideas,
      max_tokens: 32000,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 12 }],
      ...(container ? { container } : {}),
      system,
      messages,
    });
    const msg = await stream.finalMessage();
    if (msg.container?.id) container = msg.container.id;
    if (msg.stop_reason === "refusal") throw new Error("Claude가 응답을 거절함");
    texts.push(...msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])));
    if (msg.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: msg.content });
  }
  const text = texts.join("").trim();
  if (!text) throw new Error("Claude 종목 발굴 응답이 비어 있음");
  return text;
}

// ---------- 3단계: Claude 리뷰·최종 의견 ----------
export async function finalWithClaude(input: { note: string; prevNote: string | null; brief: string | null; ideas: string | null; digest: string; images: Img[] }): Promise<string> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY가 Vercel 환경변수에 없음");
  const client = new Anthropic({ timeout: 280_000, maxRetries: 1 });
  const system = `${COMMON}
역할: 리서치센터장(CIO). 투자자의 주간 투자전략과 목표 비중을 검토하고, 자료 판독 애널리스트(Gemini)와 종목 발굴 애널리스트(웹 검색)의 보고를 종합해 최종 리뷰를 씀.
태도: 칭찬보다 허점을 먼저 찾는 레드팀. 다만 결론은 실행 가능하게.
출력 형식(마크다운):
## 총평 — 3줄
## 전략 논리 점검 — 전제·인과·반대 시나리오의 허점, 데이터와 어긋나는 부분
## 목표 비중 점검 — 쏠림(종목·섹터·국가·통화), 현금, 확신도 대비 비중, 손절·매도 기준 부재. 조정 제안이 있으면 표(종목 | 노트 목표 | 제안 | 이유)
## 신규 후보 검토 — 신규 후보마다 채택/관찰/보류와 한 줄 이유 (전략·포트폴리오와의 궁합 기준)
## 지난주 대비 — 지난주 노트가 있으면 무엇이 바뀌었고 일관성은 어떤지
## 이번 주 체크리스트 — 확인할 일정·지표·가격 조건 5개 이내 (- [ ] 형식)`;
  const content: Anthropic.ContentBlockParam[] = [
    ...input.images.flatMap((im) => [
      { type: "text" as const, text: im.label },
      { type: "image" as const, source: { type: "base64" as const, media_type: im.mime as "image/png", data: im.b64 } },
    ]),
    {
      type: "text",
      text: [
        `# 투자자 이번 주 노트\n${input.note}`,
        input.prevNote ? `# 지난주 노트\n${input.prevNote}` : "# 지난주 노트\n없음",
        `# 자료 판독 브리프 (Gemini)\n${input.brief ?? "실패해서 없음 — 아래 원자료로 직접 판단"}`,
        `# 신규 종목 후보 (웹 검색)\n${input.ideas ?? "실패해서 없음"}`,
        `# 원자료\n${input.digest}`,
      ].join("\n\n"),
    },
  ];
  const stream = client.beta.messages.stream({
    model: REVIEW_MODELS.final,
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [{ role: "user", content }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("Claude가 응답을 거절함");
  const text = msg.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("")
    .trim();
  if (!text) throw new Error("Claude 응답이 비어 있음");
  return text;
}

export function aiError(e: unknown): string {
  if (e instanceof Anthropic.APIError) return `Claude API 오류 (${e.status ?? "연결"}): ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

// ---------- 토요일 자동 초안: Claude가 Gemini 브리프·원자료로 주간 노트 초안을 씀 ----------
export async function draftWithClaude(input: { brief: string | null; digest: string; prevNote: string | null; note: string }): Promise<string> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY가 Vercel 환경변수에 없음");
  const client = new Anthropic({ timeout: 280_000, maxRetries: 1 });
  const system = `${COMMON}
역할: 리서치센터장. 주말 아침에 투자자 대신 이번 주 주간 노트 초안을 미리 써 둠. 투자자는 읽고 고치기만 함.
투자자의 지난주 노트(전략·목표 비중)를 출발점으로 삼고, 이번 주 데이터로 무엇이 바뀌었는지 중심으로 씀. 투자자 1인칭 메모처럼 짧게.
출력은 아래 제목 그대로, 각 제목 아래는 개조식(- )으로:
## 이번 주 시장 판단
## 보유 종목 점검
(종목마다 한 줄: 종목명 — 이번 주 이슈 / 투자 논리 유지·약화 / 유지·확대·축소 후보)
## 관심종목 중 주목
## 주간 투자전략
## 리밸런싱 계획
(마크다운 표: 종목 | 현재 | 제안 | 이유. 현금 포함, 합계 100%)
## 다음 주 체크포인트
(일정·지표·가격 조건 5개 이내)`;
  const stream = client.beta.messages.stream({
    model: REVIEW_MODELS.final,
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [
      {
        role: "user",
        content: [
          `# 이번 주 노트 현재 상태 (목표 비중은 지난주 값에서 시작)\n${input.note}`,
          `# 지난주 노트\n${input.prevNote ?? "없음"}`,
          `# 자료 판독 브리프 (Gemini)\n${input.brief ?? "없음 — 아래 원자료로 직접 판단"}`,
          `# 원자료\n${input.digest}`,
        ].join("\n\n"),
      },
    ],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("Claude가 응답을 거절함");
  const text = msg.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("")
    .trim();
  if (!text) throw new Error("Claude 초안 응답이 비어 있음");
  return text;
}
