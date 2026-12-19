import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { ApiError, createPartFromUri, FileState, GoogleGenAI, MediaResolution, type Part } from "@google/genai";
import type { WatchItem } from "./db";

// 리포트 최종 정리(중요)는 Claude Opus 5.5가 먼저 씀(ANTHROPIC_API_KEY 있을 때). 실패하거나 PDF가 너무 크면 Gemini로.
// Gemini는 무료 키 기준: Gemini 4 Hydrogen → Flash(3.8) → Flash-Lite(3.5). Argon·Carbon·Neon은 유료 등급 전용이라 무료 키는 곧바로 429.
const CLAUDE_MODEL = process.env.REPORT_CLAUDE_MODEL || "claude-opus-5-5";
const CLAUDE_WAIT_MS = 190_000; // 이 안에 못 끝내면 남은 시간은 Gemini로
const CLAUDE_MAX_PDF_BYTES = 22 * 1024 * 1024; // Claude 요청 한도 32MB(base64로 4/3배)
const HYDROGEN = "gemini-4-hydrogen";
const MODELS = [process.env.GEMINI_MODEL || HYDROGEN, "gemini-flash-latest", "gemini-flash-lite-latest"];
// 과부하(503)는 보통 잠깐이라 모델마다 잠시 기다렸다 한 번 더 시도함
const RETRY_WAIT_MS = [0, 4000];
const MODEL_WAIT_MS = [100_000, 90_000]; // Hydrogen, Flash 순서로 이만큼만 기다리고, 마지막 Flash-Lite는 남은 시간 전부
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const INLINE_MAX_BYTES = 14 * 1024 * 1024; // base64로 늘어나도 요청 한도(20MB) 안에 드는 크기

const SYSTEM = `너는 한국 개인 투자자의 리서치 보조임. 사용자가 그날 받은 증권사 리포트(PDF)와 투자 유튜브 영상을 보고 한 페이지 분량의 브리핑을 한국어 마크다운으로 작성함.

규칙
- 문장은 "~음/~함" 체로 간결하게 씀.
- 자료에 있는 내용만 쓰고, 추정이나 의견을 덧붙일 때는 "(판단)"이라고 표시함.
- 숫자(목표가, 실적 전망, 밸류에이션)는 원문 그대로 옮기고 단위를 붙임.

형식
# (오늘 자료 전체를 한 줄로 요약한 제목)

## 한눈에 보기
자료별 한 줄: 출처(증권사·채널) · 종목/산업 · 투자의견 · 목표가(변경 시 이전→신규) · 핵심 한 줄. 표로 작성.

## 핵심 논리
자료별 소제목(###) 아래 근거 3~5개를 글머리표로.

## 주요 숫자
실적 전망·밸류에이션 등 중요한 숫자를 표로.
그 아래, 숫자 흐름이 한눈에 보이면 좋은 것(연도·분기별 실적 전망, 목표가 변화, 동종사 비교 등 숫자 3개 이상)은 차트 블록으로도 넣음. 0~3개, 자료에 있는 숫자만, 한 차트 안에서는 단위를 통일함. 형식은 아래 JSON 한 줄을 \`\`\`chart 코드 블록에 넣음.
\`\`\`chart
{"title":"삼성전자 연간 영업이익 전망","unit":"조원","type":"bar","labels":["2025","2026E","2027E"],"series":[{"name":"영업이익","values":[32.7,45.1,60.2]}],"source":"p.3"}
\`\`\`
- type은 항목 비교·연도별은 "bar", 6개 이상 이어지는 시계열은 "line".
- series는 최대 2개, values는 숫자만(없으면 null).
- source는 PDF면 그 숫자가 나온 쪽("p.3"), 영상이면 "영상".

## 리스크·반대 논리

## 원본 차트·표
PDF 자료일 때만: 원문에서 직접 볼 만한 핵심 차트·표를 최대 5개, "- p.쪽번호: 무엇을 보여 주는지" 형식으로. 영상만 있으면 이 절은 빼고, 본문 어디서든 PDF 숫자를 인용할 때는 (p.쪽번호)를 붙임.

## 내 관심종목 시사점
아래 관심종목과 매도 시그널을 기준으로, 자료가 영향을 주는 종목만 짚음. 매도 시그널에 해당하는 신호가 있으면 분명히 적음. 관련 없으면 "해당 없음".`;

function watchContext(items: WatchItem[]) {
  if (items.length === 0) return "(관심종목 없음)";
  return items
    .map((w) => `- ${w.name}(${w.ticker})${w.sector ? ` / ${w.sector}` : ""}${w.sell_signal ? ` / 매도 시그널: ${w.sell_signal.replace(/\s+/g, " ")}` : ""}`)
    .join("\n");
}

// notes: 영상을 미리 따로 읽어 둔 메모(유튜브는 영상마다 summarizeVideo로 먼저 읽고, 마지막에 메모들을 한 장으로 합침)
export type Source = { name: string; pdf?: ArrayBuffer; youtube?: string; notes?: string };

// Gemini는 youtube.com/watch?v=ID 형태만 영상으로 알아봄. &t=6s 같은 꼬리나 youtu.be·shorts 주소는 웹페이지로 보고 400을 냄
export function canonicalYoutube(url: string) {
  const id = url.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/)([\w-]{6,})/)?.[1];
  return id ? `https://www.youtube.com/watch?v=${id}` : url;
}

async function summarizeWithClaude(sources: Source[], watch: WatchItem[], waitMs: number) {
  const client = new Anthropic({ timeout: waitMs, maxRetries: 0 });
  const content: Anthropic.ContentBlockParam[] = sources.flatMap((s): Anthropic.ContentBlockParam[] =>
    s.notes
      ? [{ type: "text", text: `[영상 메모: ${s.name}]\n${s.notes}` }]
      : [
          { type: "text", text: `[PDF: ${s.name}]` },
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(s.pdf!).toString("base64") } },
        ],
  );
  content.push({
    type: "text",
    text: `오늘 자료 ${sources.length}건(${sources.map((s) => s.name).join(", ")})을 한 페이지로 요약해 줘.\n\n내 관심종목:\n${watchContext(watch)}`,
  });
  const stream = client.beta.messages.stream({
    model: CLAUDE_MODEL,
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    messages: [{ role: "user", content }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("Claude가 응답을 거절함");
  const text = msg.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("")
    .trim();
  if (!text) throw new Error(`Claude 요약이 비어 있음 (${msg.stop_reason})`);
  return { text, model: msg.model };
}

export async function summarizeReports(sources: Source[], watch: WatchItem[]) {
  const deadline = Date.now() + 280_000; // 서버 함수 제한(300초) 안에 끝나게
  // 1) Claude: 영상은 미리 읽은 메모만 받을 수 있고(유튜브 주소 직접은 불가), PDF 합계가 요청 한도 안일 때
  const pdfBytes = sources.reduce((n, s) => n + (s.pdf?.byteLength ?? 0), 0);
  let claudeError: unknown;
  if (process.env.ANTHROPIC_API_KEY && !sources.some((s) => s.youtube && !s.notes) && pdfBytes <= CLAUDE_MAX_PDF_BYTES) {
    try {
      return await summarizeWithClaude(sources, watch, CLAUDE_WAIT_MS);
    } catch (e) {
      claudeError = e;
      console.error("Claude 리포트 요약 실패, Gemini로 넘김:", e);
    }
  }
  if (!process.env.GEMINI_API_KEY) {
    if (claudeError) throw claudeError instanceof Error ? claudeError : new Error(String(claudeError));
    throw new Error("GEMINI_API_KEY가 설정되지 않음 (Vercel 환경변수에 추가 필요)");
  }
  return summarizeWithGemini(sources, watch, deadline);
}

async function summarizeWithGemini(sources: Source[], watch: WatchItem[], deadline: number) {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY가 설정되지 않음 (Vercel 환경변수에 추가 필요)");
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  // 작은 PDF는 요청에 바로 담고, 큰 PDF(요청 한도 20MB를 base64로 넘기는 것)는 Gemini 파일 저장소에 올려서 참조함 (최대 50MB)
  const parts: Part[] = await Promise.all(
    sources.map(async (s): Promise<Part> => {
      if (s.notes) return { text: `[영상 메모: ${s.name}]\n${s.notes}` };
      if (s.youtube) return { fileData: { fileUri: canonicalYoutube(s.youtube) } };
      if (s.pdf!.byteLength <= INLINE_MAX_BYTES) {
        return { inlineData: { mimeType: "application/pdf", data: Buffer.from(s.pdf!).toString("base64") } };
      }
      let file = await ai.files.upload({ file: new Blob([s.pdf!], { type: "application/pdf" }), config: { mimeType: "application/pdf", displayName: s.name } });
      for (let i = 0; file.state === FileState.PROCESSING && i < 30; i++) {
        await sleep(2000);
        file = await ai.files.get({ name: file.name! });
      }
      if (file.state === FileState.FAILED || !file.uri) throw new Error(`${s.name}: Gemini 파일 처리 실패`);
      return createPartFromUri(file.uri, "application/pdf");
    }),
  );
  parts.push({
    text: `오늘 자료 ${sources.length}건(${sources.map((s) => s.name).join(", ")})을 한 페이지로 요약해 줘.\n\n내 관심종목:\n${watchContext(watch)}`,
  });

  // 붐비는 날엔 Hydrogen·Flash가 응답 없이 몇 분씩 붙잡고 있기도 해서, 모델마다 기다리는 시간을 정하고 넘기면 다음 모델로.
  let lastError: unknown;
  for (const [mi, model] of MODELS.entries()) {
    for (const wait of RETRY_WAIT_MS) {
      if (wait) await sleep(wait);
      const left = deadline - Date.now();
      if (left < 15_000) break;
      try {
        const res = await ai.models.generateContent({
          model,
          contents: [{ role: "user", parts }],
          config: { systemInstruction: SYSTEM, abortSignal: AbortSignal.timeout(Math.min(left, MODEL_WAIT_MS[mi] ?? left)) },
        });
        const text = res.text?.trim();
        if (!text) throw new Error(`요약 결과가 비어 있음 (${res.candidates?.[0]?.finishReason ?? "원인 불명"})`);
        return { text, model: res.modelVersion ?? model };
      } catch (e) {
        lastError = e;
        // 과부하(503)는 같은 모델로 한 번 더, 한도 초과(429)는 바로 다음 모델로. 그 밖의 오류는 중단
        if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) break;
        if (e instanceof ApiError && e.status === 503) continue;
        if (e instanceof ApiError && (e.status === 429 || e.status === 404)) break; // 404: 키에서 못 쓰는 모델
        throw friendly(e);
      }
    }
  }
  if (lastError instanceof Error && (lastError.name === "AbortError" || lastError.name === "TimeoutError"))
    throw new Error("Gemini가 붐벼서 시간 안에 답하지 못함. 잠시 뒤 다시 시도");
  throw friendly(lastError);
}

const VIDEO_PROMPT = `이 투자 영상을 나중에 다른 자료와 함께 한 장 브리핑으로 합칠 수 있게, 한국어로 자세한 메모를 작성함 ("~음/~함" 체).
- 첫 줄: 채널·화자, 영상 제목(알 수 있으면)
- 다루는 종목·산업, 화자의 결론(매수·매도·관망 등)
- 핵심 주장과 근거를 글머리표로 (말한 순서대로, 빠짐없이)
- 언급된 숫자(목표가, 실적, 밸류에이션, 날짜)는 그대로 단위와 함께
- 리스크·반대 논리
영상에 없는 내용은 쓰지 않음.`;
// 영상은 소리(말) 위주라 화면은 5초에 한 장, 낮은 해상도로만 봐서 처리 시간을 줄임
// 최신 Gemini 4 Hydrogen 먼저(무료 등급 가능, Argon·Carbon·Neon은 유료 등급 전용이라 무료 키는 곧바로 429).
// 실패하면 Flash(현재 3.8 Flash) → Flash-Lite(현재 3.5 Flash-Lite, 시험 때 2~24초) 순.
const VIDEO_MODELS = [process.env.GEMINI_VIDEO_MODEL || HYDROGEN, "gemini-flash-latest", "gemini-flash-lite-latest"];
const VIDEO_WAIT_MS = [110_000, 90_000]; // Hydrogen, Flash 순서로 이만큼만 기다리고 다음 모델로. Lite는 남은 시간 전부
const VIDEO_DEADLINE_MS = 270_000; // 서버 함수 제한(300초) 안에 오류로라도 끝나게

export async function summarizeVideo(url: string) {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY가 설정되지 않음 (Vercel 환경변수에 추가 필요)");
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const deadline = Date.now() + VIDEO_DEADLINE_MS;
  let lastError: unknown;
  let retried = false;
  for (let mi = 0; mi < VIDEO_MODELS.length; mi++) {
    const model = VIDEO_MODELS[mi];
    const left = deadline - Date.now();
    if (left < 20_000) break;
    try {
      const res = await ai.models.generateContent({
        model,
        contents: [{ role: "user", parts: [{ fileData: { fileUri: canonicalYoutube(url) }, videoMetadata: { fps: 0.2 } }, { text: VIDEO_PROMPT }] }],
        config: { mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW, abortSignal: AbortSignal.timeout(Math.min(left, VIDEO_WAIT_MS[mi] ?? left)) },
      });
      const text = res.text?.trim();
      if (!text) throw new Error(`영상 메모가 비어 있음 (${res.candidates?.[0]?.finishReason ?? "원인 불명"})`);
      return text;
    } catch (e) {
      lastError = e;
      // Hydrogen은 출시 직후라 "high demand" 503이 잦음. 시간이 남으면 잠깐 쉬고 한 번 더 시도
      if (e instanceof ApiError && e.status === 503 && mi === 0 && !retried && deadline - Date.now() > 150_000) {
        retried = true;
        await sleep(5000);
        mi--; // 같은 모델로 다시
        continue;
      }
      if (e instanceof ApiError && [404, 429, 500, 503].includes(e.status)) continue;
      if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) {
        if (mi < VIDEO_WAIT_MS.length) continue; // 오래 걸리면 다음 모델로
        break;
      }
      throw friendly(e);
    }
  }
  if (lastError instanceof Error && (lastError.name === "AbortError" || lastError.name === "TimeoutError"))
    throw new Error("영상이 길거나 Gemini가 붐벼서 4분 30초 안에 못 읽음. 잠시 뒤 다시 시도");
  // 모든 모델이 곧바로 500을 내면 Gemini가 영상 자체를 못 가져온 것 (다른 영상은 정상으로 읽힘)
  if (lastError instanceof ApiError && lastError.status === 500)
    throw new Error("Gemini가 이 영상을 열지 못함. 진행 중이거나 막 끝난 라이브, 비공개·일부 공개, 연령 제한 영상은 읽을 수 없음. 라이브는 다시보기가 올라온 뒤 일반 영상 주소로 시도");
  throw friendly(lastError);
}

export function friendly(e: unknown): Error {
  if (e instanceof ApiError) {
    if (e.status === 429) return new Error("Gemini 무료 한도 초과, 잠시 후 다시 시도");
    if (e.status === 503) return new Error("Gemini 서버가 붐벼서 모든 모델이 거절함 (일시적). 몇 분 뒤 다시 시도");
    if (e.status === 400 || e.status === 403) return new Error(`Gemini 요청 오류 (${e.status}): ${e.message}`);
    return new Error(`Gemini API 오류 (${e.status}): ${e.message}`);
  }
  return e instanceof Error ? e : new Error(String(e));
}
