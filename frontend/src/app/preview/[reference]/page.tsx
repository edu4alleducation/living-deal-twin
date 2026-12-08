import { notFound, redirect } from "next/navigation";
import { guestDemos } from "../workspace-data";

export default async function PreviewReference({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params;
  const demo = guestDemos.find(item => item.reference === reference);
  if (!demo) notFound();
  redirect(`/preview?deal=${demo.id}`);
}
