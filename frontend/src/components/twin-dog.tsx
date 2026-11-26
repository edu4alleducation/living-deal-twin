"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import Image from "next/image";

import styles from "./twin-dog.module.css";
import type { TwinDogScene } from "./twin-dog-scene";

type TwinDogState = "loading" | "ready" | "unavailable";

export function TwinDog({ trackingAreaRef }: { trackingAreaRef?: RefObject<HTMLElement | null> }) {
  const root = useRef<HTMLSpanElement>(null);
  const scene = useRef<TwinDogScene | null>(null);
  const [state, setState] = useState<TwinDogState>("loading");

  useEffect(() => {
    let active = true;

    void import("./twin-dog-scene")
      .then(({ createTwinDogScene }) => {
        if (!active || !root.current) return;

        scene.current = createTwinDogScene({
          host: root.current,
          trackingArea: trackingAreaRef?.current ?? root.current,
          onReady: () => {
            if (active) setState("ready");
          },
          onUnavailable: () => {
            if (active) setState("unavailable");
          },
        });
      })
      .catch(() => {
        if (active) setState("unavailable");
      });

    return () => {
      active = false;
      scene.current?.dispose();
      scene.current = null;
    };
  }, [trackingAreaRef]);

  function onKeyDown(event: React.KeyboardEvent<HTMLSpanElement>) {
    if (state !== "ready" || !scene.current) return;

    const step = Math.PI / 18;
    switch (event.key) {
      case "ArrowLeft":
        scene.current.rotate(step, 0);
        event.preventDefault();
        break;
      case "ArrowRight":
        scene.current.rotate(-step, 0);
        event.preventDefault();
        break;
      case "ArrowUp":
        scene.current.rotate(0, step);
        event.preventDefault();
        break;
      case "ArrowDown":
        scene.current.rotate(0, -step);
        event.preventDefault();
        break;
      case "Home":
        scene.current.reset();
        event.preventDefault();
        break;
    }
  }

  return (
    <span
      ref={root}
      className={styles.root}
      data-twin-dog
      data-state={state}
      data-render-count="0"
      role="group"
      aria-label="3D商机分身"
      title="拖动或用方向键旋转，Home复位"
      aria-busy={state === "loading" ? "true" : undefined}
      tabIndex={state === "ready" ? 0 : undefined}
      onKeyDown={(event) => {
        root.current?.removeAttribute("data-pointer-focus");
        onKeyDown(event);
      }}
      onBlur={() => root.current?.removeAttribute("data-pointer-focus")}
      onPointerDown={() => {
        if (state === "ready") {
          root.current?.setAttribute("data-pointer-focus", "true");
          root.current?.focus({ preventScroll: true });
        }
      }}
    >
      <Image
        className={styles.still}
        src="/artwork/liu-kanshan-blue-earth-still.png"
        alt=""
        aria-hidden="true"
        fill
        sizes="155px"
        unoptimized
        preload
      />
    </span>
  );
}
