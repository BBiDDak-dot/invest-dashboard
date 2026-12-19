import { createHash, timingSafeEqual } from "node:crypto";
import { revalidatePath } from "next/cache";
import { update } from "@/lib/db";
import { kstToday } from "@/lib/format";
import { noteText, siteDigest } from "@/lib/noteContext";
import { aiError, briefWithGemini, draftWithClaude, noteImages } from "@/lib/noteReview";
import { currentWeights, draftBlocks, ensureWeekNote, getNote, getPrevNote, isBlankNote } from "@/lib/notes";
import { getPortfolio } from "@/lib/queries";

// 토요일 아침 자동 리서치 초안 (.github/workflows/weekly_draft.yml이 호출).
//  step=brief: 이번 주 노트를 만들고(없으면) Gemini가 한 주 데이터를 판독해 review.draftBrief에 저장
//  step=draft: Claude가 브리프·원자료·지난주 노트로 초안을 써서 노트에 채움
// 단계마다 따로 불러 서버 5분 제한을 단계별로 씀. 인증은 SUPABASE_KEY에서 만든 해시(Actions와 Vercel이 둘 다 가진 값)
export const maxDuration = 300;

function authorized(req: Request) {
  const key = process.env.SUPABASE_KEY;
  const got = req.headers.get("x-draft-token") ?? "";
  if (!key || !got) return false;
  const want = createHash("sha256").update(`weekly-draft:${key}`).digest("hex");
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function POST(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const step = params.get("step");
  try {
    const { id, created } = await ensureWeekNote();
    const note = (await getNote(id))!;
    const current = currentWeights(await getPortfolio());
    const text = noteText(note, current);
    // GitHub 예약과 Supabase 예약이 둘 다 부를 수 있어서, 6시간 안에 이미 채웠으면 건너뜀 (force=1이면 다시)
    const recent = note.review?.draftAt && Date.now() - new Date(note.review.draftAt).getTime() < 6 * 3600_000;
    if (recent && params.get("force") !== "1") return Response.json({ id, skipped: "이미 초안을 채움", url: `/notes/${id}` });

    if (step === "brief") {
      const [digest, images] = await Promise.all([siteDigest(), noteImages(note)]);
      const brief = await briefWithGemini(text, digest, images);
      await update("weekly_notes", `id=eq.${id}`, { review: { ...note.review, draftBrief: brief } });
      return Response.json({ id, created, chars: brief.length });
    }

    if (step === "draft") {
      const [digest, prev] = await Promise.all([siteDigest(), getPrevNote(note.week_start)]);
      let md: string;
      try {
        md = await draftWithClaude({ brief: note.review?.draftBrief ?? null, digest, prevNote: prev ? noteText(prev, {}) : null, note: text });
      } catch (e) {
        await update("weekly_notes", `id=eq.${id}`, { review: { ...note.review, draftError: aiError(e) } });
        throw e;
      }
      const ai = draftBlocks(md, kstToday());
      // 아직 안 쓴 노트면 초안으로 바꾸고, 이미 쓴 내용이 있으면 지난 자동 초안만 지우고 끝에 붙임
      const kept = note.blocks.filter((b) => !b.id.startsWith("ai-"));
      const blocks = isBlankNote(kept) ? ai : [...kept, ...ai];
      const review = { ...note.review, draftAt: new Date().toISOString(), draftError: undefined };
      await update("weekly_notes", `id=eq.${id}`, { blocks, review, updated_at: new Date().toISOString() });
      revalidatePath("/notes");
      revalidatePath(`/notes/${id}`);
      return Response.json({ id, created, blocks: ai.length, url: `/notes/${id}` });
    }

    return Response.json({ error: "step은 brief 또는 draft" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: aiError(e) }, { status: 500 });
  }
}
