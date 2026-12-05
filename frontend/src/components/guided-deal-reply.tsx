import type { ReactNode } from "react";
import { ChatMascot } from "./chat-mascot";
import styles from "./workspace-chat.module.css";

export function GuidedDealReply({ title, guidance, children }: {
  title: string;
  guidance?: string;
  children?: ReactNode;
}) {
  return <article className={styles.guidedReply} aria-label={title} data-guided-latest="true">
    <div className={styles.messageAuthor}><ChatMascot slot={4} size={26} />知球</div>
    <div className={styles.guidedBubble}>
      <h2>{title}</h2>
      {guidance && <p>{guidance}</p>}
      {children}
    </div>
  </article>;
}
