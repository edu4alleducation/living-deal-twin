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

export function GuidedDealReply({ title, guidance, children }: {
  title: string;
  guidance?: string;
  children?: ReactNode;
}) {
  const slot = useContext(DealChatMascotSlot);
  return <article className={styles.guidedReply} aria-label={title} data-guided-latest="true">
    <MessageAuthor assistant slot={slot} deal />
    <div className={styles.guidedBubble}>
      <h2>{title}</h2>
      {guidance && <p>{guidance}</p>}
      {children}
    </div>
  </article>;
}
