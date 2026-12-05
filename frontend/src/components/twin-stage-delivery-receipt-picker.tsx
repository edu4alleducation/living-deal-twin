"use client";

import { useId, useRef, useState, type ChangeEvent } from "react";

import { ApiError, productApi } from "@/lib/product-api/client";
import type { DealDetail, Job } from "@/lib/product-api/types";
import type { WorkspaceFile, WorkspaceFileList, WorkspaceFolder } from "@/lib/product-api/workspace-files";

import { Icon } from "./ui";
import uploadStyles from "./twin-stage-buyer-preview.module.css";
import validationStyles from "./twin-stage-delivery-receipt-picker.module.css";

const styles = { ...uploadStyles, ...validationStyles };

export type DeliveryReceiptPickerProps = {
  dealId: string;
  baseRevision: number;
  documents: DealDetail["documents"];
  choice: string;
  fileName: string;
  documentId: string;
  canEdit: boolean;
  optional: boolean;
  error?: string;
  onChange: (choice: string, fileName: string, documentId: string) => void;
  onUploaded?: () => void | Promise<void>;
};

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "文件未能添加，请重试。";
}

function documentFileName(document: DealDetail["documents"][number]) {
  return document.title || document.latest_version.file_name;
}

async function waitForUpload(jobId: string) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const job: Job = await productApi.getJob(jobId);
    if (job.status === "needs_review" || job.status === "succeeded") return job;
    if (job.status === "failed") {
      throw new ApiError(422, job.error_code ?? "upload_failed", job.error ?? "文件处理未能完成，请重试。");
    }
    await new Promise<void>(resolve => window.setTimeout(resolve, 700));
  }
  throw new ApiError(408, "upload_pending", "文件仍在后台处理，请稍后刷新商机文件。");
}

function isPdf(file: WorkspaceFile) {
  return /\.pdf$/i.test(file.filename);
}

export function DeliveryReceiptPicker({
  dealId,
  baseRevision,
  documents,
  choice,
  fileName,
  documentId,
  canEdit,
  optional,
  error,
  onChange,
  onUploaded,
}: DeliveryReceiptPickerProps) {
  const pickerId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [listOpen, setListOpen] = useState(false);
  const [listing, setListing] = useState<WorkspaceFileList | null>(null);
  const [folderPath, setFolderPath] = useState<WorkspaceFolder[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const listId = `${pickerId}-workspace-list`;
  const errorId = `${pickerId}-error`;
  const hasError = Boolean(error || pickerError);
  const dealDocuments = documents.filter(document => document.latest_version.content_type === "application/pdf");
  const workspaceFiles = listing?.files.filter(isPdf) ?? [];

  async function browse(nextFolderId: string | undefined, nextPath: WorkspaceFolder[]) {
    if (!canEdit || busy) return;
    setFolderPath(nextPath);
    setListing(null);
    setLoading(true);
    setPickerError("");
    try {
      setListing(await productApi.listWorkspaceFiles(nextFolderId));
    } catch (reason) {
      setPickerError(errorText(reason));
    } finally {
      setLoading(false);
    }
  }

  async function uploadFile(file: File, source: "local-receipt" | "workspace-receipt") {
    if (!canEdit || busy) return;
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
      setPickerError("目前只支持 PDF 文件。");
      return;
    }
    setBusy(true);
    setPickerError("");
    try {
      const accepted = await productApi.uploadDocument({
        subject: { type: "deal", id: dealId, base_revision: baseRevision },
        file,
      });
      const job = await waitForUpload(accepted.job_id);
      if (!job.document_id) {
        throw new ApiError(422, "file_document_missing", "文件已处理，但暂未生成商机文件，请稍后刷新。");
      }
      onChange(source, file.name, job.document_id);
      await onUploaded?.();
      setListOpen(false);
    } catch (reason) {
      setPickerError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function chooseWorkspaceFile(file: WorkspaceFile) {
    if (!canEdit || busy) return;
    setBusy(true);
    setPickerError("");
    try {
      const storedFile = await productApi.readWorkspacePdf(file);
      const accepted = await productApi.uploadDocument({
        subject: { type: "deal", id: dealId, base_revision: baseRevision },
        file: storedFile,
      });
      const job = await waitForUpload(accepted.job_id);
      if (!job.document_id) {
        throw new ApiError(422, "file_document_missing", "工作区文件已处理，但暂未生成商机文件，请稍后刷新。");
      }
      onChange("workspace-receipt", file.filename, job.document_id);
      await onUploaded?.();
      setListOpen(false);
    } catch (reason) {
      setPickerError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void uploadFile(file, "local-receipt");
  }

  function clearSelection() {
    setListOpen(false);
    setPickerError("");
    if (fileInput.current) fileInput.current.value = "";
    onChange("", "", "");
  }

  const selectedDocument = documentId
    ? documents.find(document => document.id === documentId)
    : undefined;
  const selectedName = fileName || (selectedDocument ? documentFileName(selectedDocument) : "");
  const selectedSource = choice === "workspace-receipt" ? "工作区" : choice === "local-receipt" ? "本地文件" : selectedDocument ? "本商机文件" : "";

  return <fieldset
    className={`${styles.documentPicker} ${hasError ? styles.invalid : ""}`}
    aria-invalid={hasError ? "true" : undefined}
    aria-describedby={hasError ? errorId : undefined}
  >
    <legend className={styles.documentLegend}>
      <span>签收单{!optional ? <span className={styles.requiredMark} aria-hidden="true">*</span> : null}</span>
    </legend>

    <div className={styles.documentActions}>
      <button
        type="button"
        className={styles.documentAction}
        disabled={!canEdit || busy}
        aria-describedby={hasError ? errorId : undefined}
        onClick={() => fileInput.current?.click()}
      >
        <Icon name="upload" size={15} />上传本地文件
      </button>
      <button
        type="button"
        className={styles.documentAction}
        disabled={!canEdit || busy}
        aria-expanded={listOpen}
        aria-controls={listId}
        aria-describedby={hasError ? errorId : undefined}
        onClick={() => {
          const next = !listOpen;
          setListOpen(next);
          if (next && !listing) void browse(undefined, []);
        }}
      >
        <Icon name="file" size={15} />从工作区选择
      </button>
    </div>

    {listOpen ? <div
      id={listId}
      className={styles.workspaceList}
      role="listbox"
      aria-label="签收单可选工作区文档"
    >
      <div className={styles.workspaceListHeading}>本商机文件</div>
      {dealDocuments.map(document => {
        const name = documentFileName(document);
        return <button
          key={document.id}
          type="button"
          role="option"
          aria-selected={documentId === document.id}
          className={`${styles.workspaceOption} ${documentId === document.id ? styles.workspaceOptionSelected : ""}`}
          onClick={() => {
            setListOpen(false);
            onChange("deal-receipt", name, document.id);
          }}
        >
          <Icon name="file" size={15} />
          <span><strong>{name}</strong><small>本商机文件</small></span>
          {documentId === document.id ? <Icon name="check" size={14} /> : null}
        </button>;
      })}
      <div className={styles.workspaceListHeading}>知球文件库{folderPath.length ? ` · ${folderPath.at(-1)?.name ?? ""}` : ""}</div>
      {folderPath.length ? <button type="button" className={styles.workspaceOption} onClick={() => void browse(folderPath.at(-1)?.parent_id ?? undefined, folderPath.slice(0, -1))}>
        <Icon name="chevron" size={15} /><span><strong>返回上一级</strong><small>工作区文件夹</small></span>
      </button> : null}
      {loading ? <span className={styles.workspaceListHeading}>正在读取文件…</span> : null}
      {!loading && listing?.folders.map(folder => <button key={folder.id} type="button" className={styles.workspaceOption} onClick={() => void browse(folder.id, [...folderPath, folder])}>
        <Icon name="file" size={15} /><span><strong>{folder.name}</strong><small>文件夹</small></span><Icon name="chevron" size={14} />
      </button>)}
      {!loading && workspaceFiles.map(file => <button key={file.id} type="button" role="option" aria-selected={false} className={styles.workspaceOption} onClick={() => void chooseWorkspaceFile(file)}>
        <Icon name="file" size={15} /><span><strong>{file.filename}</strong><small>{folderPath.length ? folderPath.map(folder => folder.name).join(" / ") : "工作区文件"}</small></span>
      </button>)}
      {!loading && listing && !listing.folders.length && !workspaceFiles.length && !dealDocuments.length ? <span className={styles.workspaceListHeading}>此位置没有可用的 PDF 文件。</span> : null}
    </div> : null}

    {selectedName ? <div className={styles.selectedDocument} role="status">
      <span className={styles.selectedDocumentIcon}><Icon name="file" size={15} /></span>
      <span className={styles.selectedDocumentText}><strong>{selectedName}</strong><small>{selectedSource}</small></span>
      <button
        type="button"
        className={styles.removeDocument}
        disabled={!canEdit || busy}
        aria-label={`移除${selectedName}`}
        onClick={clearSelection}
      >
        <Icon name="close" size={14} />
      </button>
    </div> : null}

    <input
      ref={fileInput}
      className={styles.fileInput}
      type="file"
      accept="application/pdf,.pdf"
      aria-label="上传签收单"
      aria-invalid={hasError ? "true" : undefined}
      aria-describedby={hasError ? errorId : undefined}
      onChange={handleFileChange}
    />

    {error || pickerError ? <p id={errorId} className={styles.error} role="alert">{error || pickerError}</p> : null}
  </fieldset>;
}
