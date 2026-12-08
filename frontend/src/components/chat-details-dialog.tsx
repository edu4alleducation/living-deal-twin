"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import dynamic from "next/dynamic";
import { Icon, LoadingBlock } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import styles from "./chat-home.module.css";
import type { ChatWorkflowStage } from "./deal-chat-workflow";

type TitleTarget = { id: string; title: string };
const DealDetail = dynamic(() => import("./twin-detail-workspace").then(module => module.TwinDetailContent), {
  loading: () => <LoadingBlock lines={8} />,
});

export function ChatTitleDialog({ target, onClose, onSave }: {
  target: TitleTarget; onClose: () => void; onSave: (value: TitleTarget) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [title, setTitle] = useState(target.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !title.trim()) return;
    setBusy(true);
    setError("");
    try {
      const chat = await productApi.renameSavedChat(target.id, title.trim());
      onSave(chat);
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法保存名称。");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className={styles.titleDialog} aria-labelledby={heading} onClose={onClose}
    onCancel={event => { if (busy) event.preventDefault(); }}>
    <header className={styles.dialogHeader}><h2 id={heading}>编辑对话名称</h2></header>
    <form className={styles.titleForm} onSubmit={save}>
      <input aria-label="对话名称" autoFocus value={title} maxLength={80}
        onChange={event => setTitle(event.target.value)} disabled={busy} />
      {error && <p role="alert">{error}</p>}
      <div className={styles.dialogActions}>
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
        <button type="submit" disabled={busy || !title.trim()}>保存</button>
      </div>
    </form>
  </dialog>;
}

export type DealPaneRequest = {
  section?: "delivery" | "inspection";
  findingId?: string;
  task?: { threadId: string; label: string };
  stage?: ChatWorkflowStage;
  automatic?: boolean;
  sequence: number;
};

export function PinnedDealDetails({ id, request, release, toolsTarget, onReturnToChat, onStageChange, onSelectRelease, onWorkflowPending, incomingProof, onVerificationReady }: {
  onWorkflowPending: (pending: boolean) => void;
  onVerificationReady: (ready: boolean) => void;
  incomingProof?: { id: string; acceptedOn: string | null };
  id: string; request: DealPaneRequest | null; release?: number; toolsTarget: HTMLElement | null; onReturnToChat: (release?: number) => void; onStageChange: (stage: ChatWorkflowStage) => void; onSelectRelease: (number: number) => void;
}) {
  return <aside className={styles.pinnedDetails} id="chat-deal-details" aria-label="商机详情">
    <DealDetail key={id} dealId={id} embedded pinned toolsTarget={toolsTarget} request={request} initialRelease={release} onReturnToChat={onReturnToChat} onStageChange={onStageChange} onSelectRelease={onSelectRelease} onWorkflowPending={onWorkflowPending} incomingProof={incomingProof} onVerificationReady={onVerificationReady} />
  </aside>;
}

export function DealOverviewDialog({ id, request, initialStage, initialRelease, onClose, onSelectRelease, onStageChange, onWorkflowPending, incomingProof }: {
  id: string; request: DealPaneRequest; initialStage?: ChatWorkflowStage; initialRelease?: number;
  onClose: () => void; onSelectRelease: (release: number) => void; onStageChange: (stage: ChatWorkflowStage) => void;
  onWorkflowPending: (pending: boolean) => void; incomingProof?: { id: string; acceptedOn: string | null };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [toolsTarget, setToolsTarget] = useState<HTMLDivElement | null>(null);
  const returnToChat = () => dialog.current?.close();

  useEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} className={styles.dealOverview} aria-labelledby={heading}
    onClose={event => { if (event.target === event.currentTarget) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <div className={styles.dealOverviewFrame}>
      <header className={styles.overviewToolbar}>
        <h2 id={heading}>商机详情</h2>
        <div className={styles.overviewActions}>
          <div ref={setToolsTarget} />
          <button type="button" className={styles.closeOverview} aria-label="关闭商机概览" autoFocus
            onClick={returnToChat}><Icon name="close" size={19} /></button>
        </div>
      </header>
      <div className={styles.overviewBody}>
        <DealDetail key={id} dealId={id} embedded toolsTarget={toolsTarget} request={request}
          initialStage={request.stage ?? (request.findingId ? "verification" : request.section ? "delivery" : initialStage)}
          initialChecklist={request.section === "inspection"} initialRelease={initialRelease}
          onStageChange={onStageChange} onSelectRelease={onSelectRelease} onWorkflowPending={onWorkflowPending}
          incomingProof={incomingProof} onReturnToChat={release => {
            if (typeof release === "number") onSelectRelease(release);
            returnToChat();
          }} />
      </div>
    </div>
  </dialog>;
}
