"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { TwinDogScene } from "./twin-dog-scene";
import styles from "./auth-loading.module.css";

export function AuthLoading() {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    let scene: TwinDogScene | undefined;
    // Fast session checks never download or initialize the 3D renderer.
    const timer = window.setTimeout(() => {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      void import("./twin-dog-scene").then(({ createTwinDogScene }) => {
        if (!active || !host.current) return;
        scene = createTwinDogScene({
          host: host.current,
          loading: true,
          onReady: () => { if (active) setReady(true); },
          onUnavailable: () => { if (active) setReady(false); },
        });
      }).catch(() => { if (active) setReady(false); });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
      scene?.dispose();
    };
  }, []);

  return <section className={styles.loader} role="status" aria-live="polite" data-auth-loading>
    <div ref={host} className={styles.dog} data-state={ready ? "ready" : "still"} aria-hidden="true">
      <Image className={styles.still} src="/artwork/twin-dog/loading-still.webp" alt="" width={144} height={164} unoptimized />
    </div>
    <p>正在确认登录状态…</p>
  </section>;
}
