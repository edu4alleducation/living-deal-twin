import type { components } from "@/lib/generated/api";
import type { CompanyDetail, CompanySummary, DealDetail, DealListItem, Job, JobAccepted, Activity } from "./types";

type Schemas = components["schemas"];

const activityLabels: Record<string, string> = {
  "deal.opened": "创建商机",
  "deal.edited": "更新商机信息",
  "action.completed": "确认行动",
  "action.dismissed": "关闭行动",
  "evidence.uploaded": "上传证据",
  "evidence.needs_review": "证据待人工复核",
  "evidence.accepted": "接受证据",
  "evidence.rejected": "拒绝证据",
  "source.changed": "来源有更新",
  "evidence.expired": "证据已过期",
  "requirement.revised": "修订买方要求",
  "requirement.proposed": "提议修订买方要求",
  "requirement.accept": "接受买方要求",
  "requirement.correct": "修改买方要求",
  "requirement.reject": "拒绝买方要求提议",
  "requirement.retire": "停用买方要求",
  "screening.checked": "核查交易方",
  "research.evidence_added": "添加调研证据",
};

export function backendActivity(event: Schemas["ActivityResponse"]): Activity {
  return {
    ...event,
    actor_kind: event.actor_id ? "human" : "system",
    actor_display_name: null,
    summary: typeof event.payload?.summary === "string" ? event.payload.summary : activityLabels[event.kind] ?? event.kind,
    changed_finding_ids: [],
    changed_action_ids: [],
  };
}

export function backendDealListItem(deal: Schemas["DealListItem"]): DealListItem {
  return { ...deal, next_action: deal.next_action ?? null, active_jobs: [] };
}

export function backendCompany(company: Pick<CompanySummary, "id" | "legal_name" | "jurisdiction"> & { description?: string | null }): CompanySummary {
  return { ...company, description: company.description ?? null, knowledge_revision: 1 };
}

export function backendCompanyDetail(company: Schemas["CompanyDetail"]): CompanyDetail {
  return { ...backendCompany(company), identifiers: (company.identifiers ?? []).map(item => ({ ...item, jurisdiction: item.jurisdiction ?? null })), linked_deals: company.linked_deals ?? [] };
}

export function backendDeal(deal: Schemas["DealDetail"]): DealDetail {
  // Stored case responses are enriched on reads. Older idempotent responses can
  // predate those fields, so keep the persisted manufacturer party as a fallback.
  const manufacturer = deal.manufacturer ?? deal.parties
    .filter((party) => party.role === "manufacturer")
    .map((party) => ({ id: party.company_id, legal_name: party.company_name, jurisdiction: null, description: null }))[0];
  if (!manufacturer) throw new Error("The deal is missing its manufacturer");
  const actions: DealDetail["actions"] = deal.actions.map((action) => {
    const evidenceAction = action.action_type === "provide_reference"
      || action.action_type === "clarify_and_prepare"
      || action.action_type === "provide_performance_report";
    return {
      ...action,
      finding_id: action.finding_id ?? null,
      resolution_mode: evidenceAction ? "evidence" : "acknowledgement",
      allowed_commands: action.allowed_commands ?? [],
      completed_at: null,
      completion_evidence_id: null,
    };
  });

  return {
    ...deal,
    manufacturer: backendCompany(manufacturer),
    product: deal.product ? { ...deal.product, knowledge_revision: 1, attributes: [] } : null,
    purchase_schedule: deal.purchase_schedule,
    requirements: deal.requirements.map((requirement) => ({
      ...requirement, review_status: requirement.review_status ?? "legacy", supersedes_id: requirement.supersedes_id ?? null,
    })),
    findings: deal.findings.map((finding) => ({
      ...finding,
      freshness: finding.status === "stale" ? "stale" : "current",
      valid_until: null,
      comparison: null,
    })),
    actions,
    activity: deal.activity.map(backendActivity),
    activity_next_cursor: null,
    documents: (deal.documents ?? []).map((doc) => ({
      id: doc.id,
      title: doc.filename,
      subject: { type: "deal", id: deal.id },
      review_state: doc.review_state,
      reference_id: doc.reference_id,
      units: doc.units,
      latest_version: {
        id: doc.id,
        version_no: 1,
        file_name: doc.filename,
        content_type: "application/pdf",
        size_bytes: doc.size_bytes,
        parse_state: doc.review_state === "pending" ? "needs_review" : "ready",
        source_snapshot_id: doc.provenance.source_snapshot_id,
        provenance: doc.provenance,
      },
      updated_at: doc.created_at,
    })),
    active_jobs: [],
    allowed_commands: deal.status === "active" ? ["edit", "upload_evidence", "review", "refresh"] : ["edit"],
  };
}

export function backendJobAccepted(job: Schemas["UpdatedTwin"]): JobAccepted {
  return {
    job_id: job.job_id,
    target: { type: "deal", id: job.deal.id },
    job_url: `/api/v1/jobs/${job.job_id}`,
  };
}

export function backendJob(job: Schemas["JobStatus"]): Job {
  return {
    id: job.id,
    kind: job.kind ?? "case_update",
    status: job.status,
    target: { type: "deal", id: job.deal_id },
    deal_id: job.deal_id,
    document_id: job.document_id ?? null,
    result_revision: job.result_revision ?? null,
    result_knowledge_revision: null,
    affected_deal_ids: [job.deal_id],
    review_claim_ids: [],
    review_requirement_ids: [],
    error: job.error ?? null,
    error_code: null,
  };
}
