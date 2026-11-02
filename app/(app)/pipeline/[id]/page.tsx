import { notFound } from "next/navigation";
import { z } from "zod";

import { ConversationView } from "@/components/conversation";
import { loadConversation } from "@/lib/engine";

export const metadata = { title: "Conversation" };
export const maxDuration = 300;

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const data = await loadConversation(id);
  if (!data) notFound();
  return <ConversationView data={data} />;
}
