"use client";

import { useEffect, useState } from "react";
import { regionLabel } from "@/lib/display-format";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { WorkspaceFile } from "@/lib/product-api/workspace-files";
import styles from "./workspace-chat.module.css";

function failure(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法处理询盘，请重试。";
}

export function ChatEnquiryReview({ fileId, onSaved }: { fileId: string; onSaved?: () => void }) {
  const [file, setFile] = useState<WorkspaceFile>();
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [writable, setWritable] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const draft = file?.assessment;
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
      setFile(await productApi.approveWorkspaceEnquiry(fileId, title.trim()));
      onSaved?.();
    } catch (reason) {
      if (reason instanceof ApiError && (reason.status === 0 || reason.status >= 500)) {
        const latest = await productApi.getWorkspaceFile(fileId).catch(() => undefined);
        if (latest?.assessment?.deal_id) {
          setFile(latest);
          onSaved?.();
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
    {draft?.deal_id && <a href={`/twins/${draft.deal_id}`}>查看已创建的商机</a>}
    {draft?.status === "ready" && <form onSubmit={event => { event.preventDefault(); void approve(); }}>
      <label>商机名称<input value={title} maxLength={500} required disabled={saving} readOnly={!writable}
        onChange={event => setTitle(event.target.value)} /></label>
      <p>{[draft.buyer, draft.market && regionLabel(draft.market)].filter(Boolean).join(" · ")}</p>
      {!!draft.requirements?.length && <ul>{draft.requirements.map((requirement, index) => <li key={index}>{requirement}</li>)}</ul>}
      {draft.findings?.map((finding, index) => <p key={index}>{finding.explanation}</p>)}
      {writable && <button type="submit" disabled={saving || !title.trim()}>{saving ? "正在创建商机…" : "确认创建商机"}</button>}
      {saving && <p role="status">正在保存并核对创建结果。</p>}
    </form>}
    <a href={`/files?selected=${encodeURIComponent(fileId)}`}>查看询盘原件</a>
  </div>;
}
