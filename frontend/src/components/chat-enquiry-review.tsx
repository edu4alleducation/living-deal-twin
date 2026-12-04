"use client";

import { useEffect, useState } from "react";
import { regionLabel } from "@/lib/display-format";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { WorkspaceFile } from "@/lib/product-api/workspace-files";
import styles from "./workspace-chat.module.css";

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
  const draft = file?.assessment;
  const approvedDeal = draft?.deal_id;
  const findings = (draft?.findings ?? []).filter(item =>
    !/^(知乎提供背景线索。|暂未取得知乎研究线索，)/.test(item.explanation));
  const verified = findings.filter(item => item.status === "met").length;
  const unmet = findings.filter(item => item.status === "not_met").length;
  const pending = findings.length - verified - unmet - findings.filter(item => item.status === "not_applicable").length;
  const source = <a href={`/files?selected=${encodeURIComponent(fileId)}`}>查看询盘原件</a>;
  useEffect(() => {
    let current = true;
    void Promise.all([productApi.getWorkspaceFile(fileId), productApi.getSession()]).then(([result, session]) => {
      if (!current) return;
      setFile(result);
      setTitle(result.assessment?.title ?? "");
      setWritable(session.role !== "viewer");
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
      {(verified > 0 || pending > 0 || unmet > 0) && <p className={styles.enquiryChecks} aria-label="核验概况">
        {verified > 0 && <span>已核对 {verified} 项</span>}
        {pending > 0 && <span data-pending>待核验 {pending} 项</span>}
        {unmet > 0 && <span data-pending>未满足 {unmet} 项</span>}
      </p>}
      <div className={styles.enquiryActions}>
        {writable && <button className={styles.enquiryConfirm} type="submit" disabled={saving || !title.trim()}>
          {saving ? "正在创建商机…" : "确认创建商机"}
        </button>}
        {source}
      </div>
      {saving && <p role="status">正在保存并核对创建结果。</p>}
    </form>}
    {draft?.status !== "ready" && source}
  </div>;
}
