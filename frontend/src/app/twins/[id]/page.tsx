import { TwinDetailWorkspace } from "@/components/twin-detail-workspace";

export default async function TwinDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ finding?: string | string[] }>;
}) {
  const { id } = await params;
  const { finding } = await searchParams;
  return <TwinDetailWorkspace dealId={id} initialFinding={typeof finding === "string" ? finding : undefined} />;
}
