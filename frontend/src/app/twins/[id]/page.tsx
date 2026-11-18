import { TwinDetailWorkspace } from "@/components/twin-detail-workspace";

export default async function TwinDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TwinDetailWorkspace dealId={id} />;
}
