"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { DealProgress } from "@/components/deal-progress";
import { Icon, LoadingBlock } from "@/components/ui";
import { getDetailNextStep } from "@/lib/deal-presentation";
import { ApiError, productApi } from "@/lib/product-api/client";
import styles from "./chat-home.module.css";

type TitleTarget = { id: string; title: string };
type DealOverview = {
  deal: Awaited<ReturnType<typeof productApi.getDeal>>;
  delivery: Awaited<ReturnType<typeof productApi.getDelivery>> | null;
  schedule: Awaited<ReturnType<typeof productApi.getSchedule>> | null;
};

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

export function DealOverviewDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [overview, setOverview] = useState<DealOverview>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let current = true;
    void Promise.all([
      productApi.getDeal(id),
      productApi.getDelivery(id).catch(() => null),
      productApi.getSchedule().catch(() => null),
    ]).then(([deal, delivery, schedule]) => {
      if (current) setOverview({ deal, delivery, schedule });
    }).catch(reason => {
      if (current) setError(reason instanceof ApiError ? reason.message : "暂时无法读取商机。");
    });
    return () => { current = false; };
  }, [id, attempt]);

  const url = `/twins/${id}`;
  const order = overview?.schedule?.orders.find(item => item.deal_id === id);
  const next = overview && getDetailNextStep(overview.deal, overview.delivery, order);
  function detail(view: string) {
    window.open(`${url}?view=${view}`, "_blank", "noopener,noreferrer");
  }

  return <dialog ref={dialog} className={styles.dealOverview} aria-labelledby={heading} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <div className={styles.dealOverviewFrame}>
      <header className={styles.dialogHeader}>
        <h2 id={heading}>{overview?.deal.title ?? "商机概览"}</h2>
        <button type="button" aria-label="关闭商机概览" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
      </header>
      {error ? <p role="alert">{error} <button type="button" onClick={() => { setError(""); setAttempt(value => value + 1); }}>重试</button></p>
        : !overview || !next ? <LoadingBlock lines={4} /> : <>
          <dl className={styles.overviewFacts}>
            <div><dt>商业阶段</dt><dd>{next.stage}</dd></div>
            <div><dt>下一步</dt><dd>{next.text}</dd></div>
          </dl>
          <DealProgress deal={overview.deal} items={overview.deal.activity} loading={false} error={null}
            hasMore={false} nextStep={next} delivery={overview.delivery} order={order} compact
            onEvidence={() => detail("evidence")}
            onOpenContext={context => detail(context === "commercial" ? "delivery" : context === "requirements" ? "requirements" : "evidence")} />
        </>}
      <Link className={styles.overviewLink} href={url}>打开完整商机</Link>
    </div>
  </dialog>;
}
