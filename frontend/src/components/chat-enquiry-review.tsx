"use client";

import { useEffect, useId, useState } from "react";
import { regionLabel } from "@/lib/display-format";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { WorkspaceFile } from "@/lib/product-api/workspace-files";
import { Icon } from "./ui";
import styles from "./workspace-chat.module.css";

type FindingGroup = "verified" | "pending" | "unmet";

const findingGroupLabels: Record<FindingGroup, string> = {
  verified: "已核对",
  pending: "待核验",
  unmet: "未满足",
};

function failure(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法处理询盘，请重试。";
}

export function ChatEnquiryReview({ fileId, onApproved }: { fileId: string; onApproved: (dealId: string) => void }) {
  const [file, setFile] = useState<WorkspaceFile>();
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [writable, setWritable] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [openGroup, setOpenGroup] = useState<FindingGroup | null>(null);
  const findingsRegionId = useId();
  const draft = file?.assessment;
  const approvedDeal = draft?.deal_id;
  const findings = (draft?.findings ?? []).filter(item =>
    !/^(知乎提供背景线索。|暂未取得知乎研究线索，)/.test(item.explanation));
  const findingsByGroup: Record<FindingGroup, typeof findings> = {
    verified: findings.filter(item => item.status === "met"),
    pending: findings.filter(item => !["met", "not_met", "not_applicable"].includes(item.status)),
    unmet: findings.filter(item => item.status === "not_met"),
  };
  useEffect(() => {
    let current = true;
    void Promise.all([productApi.getWorkspaceFile(fileId), productApi.getSession()]).then(([result, session]) => {
      if (!current) return;
      setFile(result);
      setTitle(result.assessment?.title ?? "");
      setWritable(session.role !== "viewer");
      setOpenGroup(null);
    }).catch(reason => { if (current) setError(failure(reason)); });
    return () => { current = false; };
  }, [fileId, attempt]);

  async function approve() {
    if (!title.trim() || saving || !writable) return;
    setSaving(true);
    setError("");
    try {
      const approved = await productApi.approveWorkspaceEnquiry(fileId, title.trim());
      setFile(approved);
      if (approved.assessment?.deal_id) onApproved(approved.assessment.deal_id);
    } catch (reason) {
      if (reason instanceof ApiError && (reason.status === 0 || reason.status >= 500)) {
        const latest = await productApi.getWorkspaceFile(fileId).catch(() => undefined);
        if (latest?.assessment?.deal_id) {
          setFile(latest);
          onApproved(latest.assessment.deal_id);
          return;
        }
      }
      setError(failure(reason));
    } finally { setSaving(false); }
  }

  return <div className={styles.enquiry}>
    {error && <div role="alert">{error}{!file && <button type="button" onClick={() => {
      setError(""); setAttempt(value => value + 1);
    }}>重试</button>}</div>}
    {!file && !error && <p role="status">正在读取询盘评估…</p>}
    {approvedDeal && <button type="button" onClick={() => onApproved(approvedDeal)}>打开商机对话</button>}
    {draft?.status === "ready" && <form onSubmit={event => { event.preventDefault(); void approve(); }}>
      <div className={styles.enquiryIdentity}>
        <label>商机名称<input value={title} maxLength={500} required disabled={saving} readOnly={!writable}
          onChange={event => setTitle(event.target.value)} /></label>
        {(draft.buyer || draft.market) && <p>{[draft.buyer, draft.market && regionLabel(draft.market)].filter(Boolean).join(" · ")}</p>}
      </div>
      {!!draft.requirements?.length && <div className={styles.enquiryRequirements}><strong>买方要求</strong>
        <ul>{draft.requirements.map((requirement, index) => <li key={index}>{requirement}</li>)}</ul>
      </div>}
      {Object.values(findingsByGroup).some(group => group.length > 0) && <div className={styles.enquiryChecks} role="group" aria-label="核验概况">
        {(Object.keys(findingGroupLabels) as FindingGroup[]).map(group => {
          const count = findingsByGroup[group].length;
          if (!count) return null;
          const expanded = openGroup === group;
          return <button key={group} type="button" className={styles.enquiryCheck} data-group={group}
            data-active={expanded || undefined} aria-expanded={expanded} aria-controls={findingsRegionId}
            onClick={() => setOpenGroup(current => current === group ? null : group)}>
            <span>{findingGroupLabels[group]} {count} 项</span>
          </button>;
        })}
      </div>}
      <div id={findingsRegionId} className={styles.enquiryFindings} data-group={openGroup ?? undefined}
        role="region" aria-label={openGroup ? `${findingGroupLabels[openGroup]}明细` : "核验明细"} hidden={!openGroup}>
        {openGroup && <ul>
          {findingsByGroup[openGroup].map((finding, index) => <li key={`${finding.kind}-${index}`}>
            <Icon name={openGroup === "verified" ? "check" : openGroup === "unmet" ? "warning" : "clock"} size={16} />
            <span className={styles.enquiryFindingExplanation}>{finding.explanation}</span>
          </li>)}
        </ul>}
      </div>
      <div className={styles.enquiryActions}>
        {writable && <button className={styles.enquiryConfirm} type="submit" disabled={saving || !title.trim()}>
          {saving ? "正在创建商机…" : "确认创建商机"}
        </button>}
      </div>
      {saving && <p role="status">正在保存并核对创建结果。</p>}
    </form>}
  </div>;
}
