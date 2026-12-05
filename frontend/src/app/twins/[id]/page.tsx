import { TwinDetailWorkspace } from "@/components/twin-detail-workspace";

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const INITIAL_PANELS = new Set(["requirements", "risks", "compliance", "evidence"] as const);
type InitialPanel = "requirements" | "risks" | "compliance" | "evidence";

function safeInitialPanel(value: string | string[] | undefined): InitialPanel | undefined {
  if (typeof value !== "string" || !INITIAL_PANELS.has(value as InitialPanel)) return undefined;
  return value as InitialPanel;
}

export default async function TwinDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ finding?: string | string[]; view?: string | string[]; from_company?: string | string[]; panel?: string | string[]; release?: string | string[] }>;
}) {
  const { id } = await params;
  const { finding, view, from_company, panel, release } = await searchParams;
  const initialPanel = safeInitialPanel(panel);
  return <TwinDetailWorkspace
    dealId={id}
    returnCompanyId={typeof from_company === "string" && UUID_PATTERN.test(from_company) ? from_company : undefined}
    initialPanel={initialPanel}
    initialEvidence={view === "evidence"}
    initialRequirements={view === "requirements"}
    feishuUpload={view === "upload"}
    initialWorkflow={view === "trade"}
    initialDelivery={view === "delivery"}
    initialStage={view === "quote" || view === "buyer" ? view : undefined}
    initialRelease={typeof release === "string" && /^(?:[1-9][0-9]?|100)$/.test(release) ? Number(release) : undefined}
    initialFinding={typeof finding === "string" ? finding : undefined}
  />;
}
