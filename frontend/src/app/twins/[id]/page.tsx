import { TwinDetailWorkspace } from "@/components/twin-detail-workspace";

export default async function TwinDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ finding?: string | string[]; view?: string | string[]; from_company?: string | string[]; release?: string | string[] }>;
}) {
  const { id } = await params;
  const { finding, view, from_company, release } = await searchParams;
  return <TwinDetailWorkspace
    dealId={id}
    returnCompanyId={typeof from_company === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(from_company) ? from_company : undefined}
    initialEvidence={view === "evidence"}
    initialRequirements={view === "requirements"}
    feishuUpload={view === "upload"}
    initialWorkflow={view === "trade"}
    initialDelivery={view === "delivery"}
    initialRelease={typeof release === "string" && /^(?:[1-9][0-9]?|100)$/.test(release) ? Number(release) : undefined}
    initialFinding={typeof finding === "string" ? finding : undefined}
  />;
}
