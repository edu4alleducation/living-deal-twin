"use client";

import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import styles from "./workspace-chat.module.css";

const WorkspaceConversation = dynamic(() => import("./workspace-chat").then(module => module.Conversation));
const Chat = createContext<{ launch: (release?: number) => void }>({ launch: () => {} });

export function useWorkspaceChat() { return useContext(Chat).launch; }

export function WorkspaceChatHost({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const dealId = /^\/twins\/([0-9a-f-]{36})$/i.exec(pathname)?.[1] ?? null;
  const [open, setOpen] = useState(false);
  const launchFocus = useRef<HTMLElement | null>(null);

  const [initialRelease, setInitialRelease] = useState<number>();

  function launch(release?: number) {
    if (!dealId) {
      router.push("/");
      return;
    }
    launchFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setInitialRelease(typeof release === "number" ? release : undefined);
    setOpen(true);
  }

  function close() {
    setOpen(false);
    const trigger = launchFocus.current;
    window.requestAnimationFrame(() => trigger?.focus());
  }

  return <Chat.Provider value={{ launch }}>
    {children}
    {open && dealId && <aside role="dialog" aria-label="商机分身聊天" className={styles.panel}
      onKeyDown={event => { if (event.key === "Escape") close(); }}>
      <header className={styles.header}>
        <strong>问这笔商机</strong>
        <button type="button" aria-label="关闭聊天" onClick={close}>×</button>
      </header>
      <WorkspaceConversation key={dealId} dealId={dealId} initialDeliveryRelease={initialRelease} onOpenDeal={id => router.push(`/twins/${id}`)}
        onViewDeal={(section, findingId) => router.push(`/twins/${dealId}${
          findingId ? `?finding=${encodeURIComponent(findingId)}` : section ? "?view=delivery" : ""}`)} />
    </aside>}
  </Chat.Provider>;
}
