"use client";

import { useEffect, useId, useRef } from "react";

import { Icon } from "@/components/ui";
import { displayBusinessText } from "@/lib/deal-presentation";
import type { components } from "@/lib/generated/api";

import styles from "./quote-approval-history.module.css";

type Schemas = components["schemas"];
type Case = Schemas["DeliveryCase"];
type DeliveryRecord = Schemas["DeliveryRecord"];
type QuotePacket = Schemas["QuotePacket"];
type QuotePacketItem = Schemas["QuotePacketItem"];

export type QuoteApprovalHistoryProps = {
  delivery?: Case | null;
  record?: DeliveryRecord;
  onEvidence?: (id: string) => void;
  actorNames?: Record<string, string>;
};

const beijingDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function dateText(value?: string | null) {
  if (!value) return "未记录";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return beijingDate.format(date);
}

function actorText(actor: string | null | undefined, actorNames?: Record<string, string>) {
  if (!actor) return "已记录";
  if (actorNames?.[actor]) return actorNames[actor];
  return /^[0-9a-f-]{36}$/i.test(actor) ? "工作区成员" : actor;
}

function packetStatus(item: QuotePacketItem) {
  if (item.checklist_status === "verified" || item.status === "met") return "已满足";
  if (item.checklist_status === "approved_to_proceed") return "已批准继续";
  if (item.status === "not_applicable") return "不适用";
  if (item.checklist_status === "reference") return "参考资料";
  if (item.status === "not_met") return "未满足";
  return "待核验";
}

function approvalPackets(delivery: Case | null | undefined, record: DeliveryRecord | undefined) {
  const packets = [
    ...(delivery?.packet?.approved_at ? [delivery.packet] : []),
    ...(record?.quote_history ?? []),
  ];
  return packets.filter((packet, index) => packets.findIndex(item => item.revision === packet.revision) === index);
}

function EvidenceLinks({ ids, onEvidence }: { ids: string[]; onEvidence?: (id: string) => void }) {
  if (!ids.length) return null;
  return <div className={styles.evidenceLinks} aria-label="核验来源">
    {ids.map((id, index) => onEvidence ?
      <button key={id} type="button" onClick={() => onEvidence(id)}>来源 {index + 1}</button> :
      <span key={id}>来源 {index + 1}</span>)}
  </div>;
}

function QuoteSnapshot({ packet, onEvidence }: { packet: QuotePacket; onEvidence?: (id: string) => void }) {
  return <section className={styles.snapshot} aria-labelledby={`quote-snapshot-${packet.revision}`}>
    <div className={styles.snapshotHeader}>
      <h3 id={`quote-snapshot-${packet.revision}`}>批准时的核验结果</h3>
      <span>第 {packet.revision} 版</span>
    </div>
    <ul className={styles.items}>
      {packet.items.map((item, index) => {
        const explanation = displayBusinessText(item.explanation);
        const exception = displayBusinessText(item.exception);
        return <li key={`${packet.revision}-${item.label}-${index}`} className={styles.item}>
          <div className={styles.itemHeader}>
            <span className={styles.itemLabel}>{item.label}</span>
            <span className={styles.itemStatus}>{packetStatus(item)}</span>
          </div>
          {explanation ? <p>{explanation}</p> : null}
          {exception ? <p className={styles.exception}>已接受的风险 · {exception}</p> : null}
          <EvidenceLinks ids={item.evidence_ids} onEvidence={onEvidence} />
        </li>;
      })}
    </ul>
  </section>;
}

export function QuoteApprovalHistory({ delivery, record, onEvidence, actorNames }: QuoteApprovalHistoryProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const sourceRecord = record ?? delivery?.record;
  const packets = approvalPackets(delivery, sourceRecord);
  const receipt = sourceRecord?.quote;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    function restoreFocus() {
      triggerRef.current?.focus();
    }
    dialog.addEventListener("close", restoreFocus);
    return () => dialog.removeEventListener("close", restoreFocus);
  }, []);

  if (!receipt && !packets.length) return null;

  function openHistory() {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }

  return <>
    <button ref={triggerRef} type="button" className={styles.trigger} aria-label="报价审批记录" aria-haspopup="dialog" onClick={openHistory}>
      报价审批记录{packets.length ? <span aria-hidden="true"> · {packets.length} 个版本</span> : null}
    </button>
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={() => undefined}
      onClick={event => {
        if (event.target === event.currentTarget) dialogRef.current?.close();
      }}
    >
      <div className={styles.dialogFrame} onClick={event => event.stopPropagation()}>
        <header className={styles.dialogHeader}>
          <div>
            <p className={styles.eyebrow}>报价审核</p>
            <h2 id={titleId}>报价审批记录</h2>
          </div>
          <button type="button" className={styles.closeButton} aria-label="关闭报价审批记录" onClick={() => dialogRef.current?.close()}>
            <Icon name="close" size={17} />
          </button>
        </header>
        <div className={styles.dialogBody}>
          {receipt?.text ? <p className={styles.receipt}>{displayBusinessText(receipt.text) ?? receipt.text}</p> : null}
          {packets.length ? packets.map(packet => {
            const isCurrentPacket = packet === delivery?.packet;
            const approvalAt = packet.approved_at ?? (isCurrentPacket ? receipt?.at : null);
            const approvedBy = packet.approved_by ?? (isCurrentPacket ? receipt?.actor : null);
            return <section key={packet.revision} className={styles.version} aria-label={`报价第 ${packet.revision} 版`}>
              <dl className={styles.versionMeta}>
                <div><dt>版本</dt><dd>第 {packet.revision} 版</dd></div>
                <div><dt>批准记录时间</dt><dd>{dateText(approvalAt)}</dd></div>
                <div><dt>批准人</dt><dd>{actorText(approvedBy, actorNames)}</dd></div>
              </dl>
              <QuoteSnapshot packet={packet} onEvidence={onEvidence ? id => { dialogRef.current?.close(); onEvidence(id); } : undefined} />
            </section>;
          }) : receipt ? <section className={styles.version} aria-label="报价审批记录">
            <dl className={styles.versionMeta}>
              <div><dt>版本</dt><dd>未记录</dd></div>
              <div><dt>批准记录时间</dt><dd>{dateText(receipt.at)}</dd></div>
              <div><dt>批准人</dt><dd>{actorText(receipt.actor, actorNames)}</dd></div>
            </dl>
            <p className={styles.emptySnapshot}>暂无附带的批准时核验结果。</p>
          </section> : <p className={styles.emptySnapshot}>暂无附带的批准时核验结果。</p>}
          {!receipt && packets.some(packet => !packet.approved_at) ? <p className={styles.note}>部分历史版本未保存批准时间。</p> : null}
        </div>
        <footer className={styles.dialogFooter}>
          <button type="button" className={styles.closeAction} onClick={() => dialogRef.current?.close()}>关闭</button>
        </footer>
      </div>
    </dialog>
  </>;
}
