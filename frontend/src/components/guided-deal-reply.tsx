import { createContext, useContext, type ReactNode } from "react";
import { ChatMascot } from "./chat-mascot";
import styles from "./workspace-chat.module.css";

export const DealChatMascotSlot = createContext<number | null | undefined>(undefined);

export function MessageAuthor({ assistant, slot, deal }: { assistant: boolean; slot?: number | null; deal: boolean }) {
  return <div className={styles.messageAuthor}>
    {assistant && (!deal || slot != null) && <ChatMascot slot={slot} size={26} />}
    {assistant ? "知球" : "你"}
  </div>;
}

export function WorkflowInstruction({ children, complete, onOpen }: {
  children: ReactNode;
  complete?: boolean;
  onOpen: () => void;
}) {
  return <button type="button" className={`${styles.guidedBubble} ${styles.workflowInstruction}`} onClick={onOpen}>
    <span>{children}</span>
    <span className={styles.instructionAction}>{complete ? <span className={styles.instructionComplete}>已执行</span> : "查看步骤"} <span aria-hidden="true">›</span></span>
  </button>;
}

export function GuidedDealReply({ title, guidance, children, latest = true }: {
  title: string;
  guidance?: string;
  children?: ReactNode;
  latest?: boolean;
}) {
  const slot = useContext(DealChatMascotSlot);
  return <article className={styles.guidedReply} aria-label={title} data-guided-latest={latest || undefined}>
    <MessageAuthor assistant slot={slot} deal />
    <div className={styles.guidedBubble}>
      <h2>{title}</h2>
      {guidance && <p>{guidance}</p>}
      {children}
    </div>
  </article>;
}
