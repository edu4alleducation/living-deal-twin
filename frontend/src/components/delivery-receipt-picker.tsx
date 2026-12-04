"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button, Icon } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import { shortRecordId } from "@/lib/display-format";
import type { DocumentSummary } from "@/lib/product-api/types";
import type { WorkspaceFile, WorkspaceFileList, WorkspaceFolder } from "@/lib/product-api/workspace-files";

import styles from "./delivery-receipt-picker.module.css";

export type DeliveryReceiptPickerProps = {
  purpose?: "buyer" | "quotation";
  documents: DocumentSummary[];
  selectedReceiptId: string;
  confirmationDocumentId?: string | null;
  selectedConfirmationId?: string;
  canSelectExisting: boolean;
  uploadAllowed: boolean;
  disabled?: boolean;
  onSelectExisting: (documentId: string) => void;
  onUpload?: () => void;
  onStoredFile?: (file: WorkspaceFile) => Promise<void>;
};

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : "暂时无法读取文件，请重试。";
}

function reviewStateLabel(state: DocumentSummary["review_state"]) {
  if (state === "accepted") return "已审核";
  if (state === "rejected") return "已拒绝";
  return "待复核";
}

function documentFileName(document: DocumentSummary) {
  return document.title || document.latest_version.file_name;
}

function isPdf(file: WorkspaceFile) {
  return /\.pdf$/i.test(file.filename);
}

function PickerDialog({
  purpose,
  documents,
  selectedReceiptId,
  confirmationDocumentId,
  selectedConfirmationId,
  canSelectExisting,
  uploadAllowed,
  disabled,
  onSelectExisting,
  onUpload,
  onStoredFile,
  close,
}: DeliveryReceiptPickerProps & { close: () => void }) {
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [listing, setListing] = useState<WorkspaceFileList | null>(null);
  const [folderId, setFolderId] = useState<string>();
  const [folderPath, setFolderPath] = useState<WorkspaceFolder[]>([]);
  const [loading, setLoading] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState("");

  const availableDocuments = documents.filter(document =>
    document.id !== confirmationDocumentId && document.id !== selectedConfirmationId,
  );
  const folders = listing?.folders ?? [];
  const pdfFiles = listing?.files.filter(isPdf) ?? [];
  const canBrowseLibrary = Boolean(onStoredFile && (uploadAllowed || canSelectExisting));

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    window.requestAnimationFrame(() => heading.current?.focus());
    return () => node?.close();
  }, []);

  async function browse(nextFolderId: string | undefined, nextPath: WorkspaceFolder[]) {
    if (disabled || selecting) return;
    setFolderId(nextFolderId);
    setFolderPath(nextPath);
    setListing(null);
    setLoading(true);
    setError("");
    try {
      const result = await productApi.listWorkspaceFiles(nextFolderId);
      setListing(result);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading(false);
    }
  }

  function retry() {
    void browse(folderId, folderPath);
  }

  function back() {
    const nextPath = folderPath.slice(0, -1);
    void browse(nextPath.at(-1)?.id, nextPath);
  }

  async function chooseStoredFile(file: WorkspaceFile) {
    if (!onStoredFile || !uploadAllowed || disabled || selecting) return;
    setSelecting(true);
    setError("");
    try {
      await onStoredFile(file);
      close();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSelecting(false);
    }
  }

  return <dialog
    ref={dialog}
    className={styles.dialog}
    aria-labelledby={headingId}
    onCancel={event => {
      event.preventDefault();
      if (!selecting) close();
    }}
  >
    <div className={styles.content}>
      <header className={styles.header}>
        <div>
          <h2 id={headingId} ref={heading} tabIndex={-1}>{purpose === "buyer" ? "选择买方确认单" : purpose === "quotation" ? "选择已接受的报价" : "选择签收文件"}</h2>
        </div>
        <Button type="button" tone="quiet" aria-label="关闭" onClick={close} disabled={selecting}>
          <Icon name="close" size={16} />
        </Button>
      </header>

      <section className={styles.section} aria-label="选择文件来源">
        <div className={styles.sourceActions}>
          {onUpload ? <Button
            type="button"
            tone="quiet"
            disabled={!uploadAllowed || disabled || selecting}
            onClick={() => {
              close();
              onUpload();
            }}
          ><Icon name="upload" size={15} />从电脑上传</Button> : null}
          {onStoredFile ? <Button
            type="button"
            tone="quiet"
            disabled={!canBrowseLibrary || disabled || loading || selecting}
            onClick={() => { void browse(undefined, []); }}
          ><Icon name="file" size={15} />从知球文件库选择</Button> : null}
        </div>
      </section>

      {loading ? <p className={styles.status} role="status">正在读取文件…</p> : null}
      {error ? <p className={styles.error} role="alert">{error} <button type="button" onClick={retry} disabled={loading || selecting || disabled}>重试</button></p> : null}

      <section className={styles.section} aria-labelledby={`${headingId}-case-files`}>
        <div className={styles.sectionHeading}>
          <h3 id={`${headingId}-case-files`}>本商机文件</h3>
        </div>
        {availableDocuments.length ? <ul className={styles.fileList}>
          {availableDocuments.map(document => <li key={document.id}>
            <button
              type="button"
              className={styles.fileButton}
              disabled={!canSelectExisting || disabled || selecting}
              aria-label={documentFileName(document)}
              aria-pressed={document.id === selectedReceiptId}
              onClick={() => {
                onSelectExisting(document.id);
                close();
              }}
            >
              <Icon name="file" size={16} />
              <span className={styles.fileName}>{documentFileName(document)}</span>
              <span className={styles.fileState} aria-hidden="true">{reviewStateLabel(document.review_state)}</span>
            </button>
          </li>)}
        </ul> : <p className={styles.empty}>{purpose === "buyer" ? "请选择文件库中的买方确认单，或上传 PDF。" : "暂无可用的本商机签收文件。"}</p>}
        {!canSelectExisting && availableDocuments.length ? <p className={styles.permissionHint}>当前成员没有选择本商机文件的权限。</p> : null}
      </section>

      {onStoredFile && (listing || loading || error) ? <section className={styles.section} aria-labelledby={`${headingId}-library`}>
        <div className={styles.sectionHeading}>
          <div className={styles.libraryHeading}>
            {folderPath.length ? <Button type="button" tone="quiet" className={styles.backButton} disabled={loading || selecting} onClick={back}>返回上一级</Button> : null}
            <h3 id={`${headingId}-library`}>知球文件库</h3>
          </div>
          <span>{folderPath.length ? folderPath.at(-1)?.name : "全部文件"}</span>
        </div>
        {!loading && !error && folders.length ? <div className={styles.folderList}>
          {folders.map(folder => <Button key={folder.id} type="button" tone="quiet" disabled={loading || selecting} onClick={() => { void browse(folder.id, [...folderPath, folder]); }}>
            <Icon name="file" size={15} />{folder.name}<Icon name="chevron" size={13} />
          </Button>)}
        </div> : null}
        {!loading && !error && pdfFiles.length ? <ul className={styles.fileList}>
          {pdfFiles.map(file => <li key={file.id}>
            <button type="button" className={styles.fileButton} aria-label={pdfFiles.filter(item => item.filename === file.filename).length > 1 ? `${file.filename} · ${shortRecordId(file.id)}` : file.filename} disabled={selecting || !uploadAllowed} onClick={() => void chooseStoredFile(file)}>
              <Icon name="file" size={16} />
              <span className={styles.fileName}>{file.filename}{pdfFiles.filter(item => item.filename === file.filename).length > 1 ? ` · ${shortRecordId(file.id)}` : ""}</span>
              {selecting ? <span className={styles.fileState} aria-hidden="true">添加中…</span> : null}
            </button>
          </li>)}
        </ul> : null}
        {!loading && !error && !folders.length && !pdfFiles.length ? <p className={styles.empty}>此位置没有可用的 PDF 文件。</p> : null}
        {!uploadAllowed ? <p className={styles.permissionHint}>当前成员没有从文件库添加文件的权限。</p> : null}
      </section> : null}
    </div>
  </dialog>;
}

export function DeliveryReceiptPicker(props: DeliveryReceiptPickerProps) {
  const [open, setOpen] = useState(false);
  const disabled = props.disabled ?? false;
  const canOpen = !disabled && (props.canSelectExisting || props.uploadAllowed);
  const name = props.purpose === "buyer" ? "买方确认单" : props.purpose === "quotation" ? "已接受的报价" : "签收文件";
  const label = props.selectedReceiptId ? (props.purpose ? `更换${name}` : "更换") : `添加${name}${props.purpose ? "（选填）" : ""}`;

  return <>
    <button
      type="button"
      className={styles.trigger}
      disabled={!canOpen}
      onClick={() => setOpen(true)}
    ><Icon name={props.selectedReceiptId ? "edit" : "plus"} size={14} />{label}</button>
    {open ? <PickerDialog {...props} close={() => setOpen(false)} /> : null}
  </>;
}
