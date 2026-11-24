import { TwinDetailWorkspace } from "@/components/twin-detail-workspace";

export default async function TwinDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ finding?: string | string[]; view?: string | string[] }>;
}) {
  const { id } = await params;
  const { finding, view } = await searchParams;
  return <TwinDetailWorkspace
    dealId={id}
    initialEvidence={view === "evidence"}
    feishuUpload={view === "upload"}
    initialFinding={typeof finding === "string" ? finding : undefined}
  />;
}
