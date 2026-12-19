import Link from "next/link";
import { notFound } from "next/navigation";
import { getPortfolio } from "@/lib/queries";
import { currentWeights, getNote, imageUrls } from "@/lib/notes";
import { NoteEditor } from "./NoteEditor";
import { DeleteNote } from "./DeleteNote";

// AI 리뷰 서버 액션이 이 페이지에서 실행되므로 단계마다 5분까지 기다림
export const maxDuration = 300;

export default async function NotePage({ params }: PageProps<"/notes/[id]">) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const note = await getNote(id).catch(() => null);
  if (!note) notFound();
  const [urls, pf] = await Promise.all([imageUrls(note.blocks), getPortfolio()]);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-sm">
        <Link href="/notes" className="text-zinc-500 hover:underline">
          ← 주간 노트 목록
        </Link>
        <DeleteNote id={id} />
      </div>
      <NoteEditor
        id={id}
        initialTitle={note.title ?? ""}
        initialBlocks={note.blocks}
        initialTargets={note.targets}
        initialUrls={urls}
        current={currentWeights(pf)}
        review={note.review}
      />
    </div>
  );
}
