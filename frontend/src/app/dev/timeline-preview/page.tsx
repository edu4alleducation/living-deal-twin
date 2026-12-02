import { notFound } from "next/navigation";

import { TimelinePreview } from "@/components/timeline-preview";
import type { TimelinePreviewScenario } from "@/lib/timeline-preview-fixtures";

type SearchParams = Promise<{ scenario?: string | string[] }>;

export default async function TimelinePreviewPage({ searchParams }: { searchParams: SearchParams }) {
  if (process.env.NODE_ENV !== "development") notFound();
  const params = await searchParams;
  const requested = Array.isArray(params.scenario) ? params.scenario[0] : params.scenario;
  const scenario: TimelinePreviewScenario = requested === "branches" ? "branches" : "single";
  return <TimelinePreview scenario={scenario} />;
}
