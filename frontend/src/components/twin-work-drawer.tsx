"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { Icon } from "@/components/ui";
import styles from "./twin-work-drawer.module.css";

export function TwinWorkDrawer({ title, children, onClose, wide = false }: {
  title: string; children: ReactNode; onClose: () => void; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal(); }, []);
  return <dialog ref={ref} className={styles.drawer} data-wide={wide || undefined}
    aria-labelledby={heading}
    onClose={event => { if (event.target === event.currentTarget) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) ref.current?.close(); }}>
    <header className={styles.header}>
      <h2 id={heading}>{title}</h2>
      <button type="button" aria-label={`关闭${title}`} onClick={() => ref.current?.close()}><Icon name="close" size={20} /></button>
    </header>
    <div className={styles.body}>{children}</div>
  </dialog>;
}
