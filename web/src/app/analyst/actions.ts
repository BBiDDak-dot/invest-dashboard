"use server";

import { revalidatePath } from "next/cache";
import { remove } from "@/lib/db";

export async function deleteAnalystChat(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return;
  await remove("analyst_chats", `id=eq.${id}`);
  revalidatePath("/analyst");
}
