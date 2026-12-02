"use client";

import { useId, useState, type ReactNode } from "react";
import styles from "./action-hint.module.css";

export function ActionHint({ label, reason, children }: { label: string; reason?: string | null; children: ReactNode }) {
  const id = useId();
  const [dismissed, setDismissed] = useState(false);
  return <span className={styles.trigger} tabIndex={reason ? 0 : undefined}
    role={reason ? "group" : undefined} aria-label={reason ? label : undefined}
    aria-describedby={reason ? id : undefined} data-dismissed={dismissed}
    onPointerEnter={() => setDismissed(false)} onFocus={() => setDismissed(false)}
    onPointerDown={reason ? event => event.currentTarget.focus() : undefined}
    onKeyDown={event => { if (event.key === "Escape") setDismissed(true); }}>
    {children}
    {reason ? <span id={id} role="tooltip" className={styles.hint}>{reason}</span> : null}
  </span>;
}
