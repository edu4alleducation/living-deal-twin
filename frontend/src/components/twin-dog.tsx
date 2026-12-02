"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import Image from "next/image";

import { useWorkspaceChat } from "./workspace-chat";
import styles from "./twin-dog.module.css";
import type { TwinDogScene, TwinDogTrackingMode } from "./twin-dog-scene";

type TwinDogState = "loading" | "ready" | "unavailable";

export function TwinDog({ trackingAreaRef, trackingMode = "local", fallbackSrc }: {
  trackingAreaRef?: RefObject<HTMLElement | null>; trackingMode?: TwinDogTrackingMode;
  fallbackSrc?: string;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const launchChat = useWorkspaceChat();
  const tap = useRef<{ x: number; y: number; moved: boolean } | null>(null);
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
          trackingMode,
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
  }, [trackingAreaRef, trackingMode]);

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

  const still = <Image
    className={styles.still}
    src={fallbackSrc ?? "/artwork/liu-kanshan-blue-earth-still.png"}
    alt=""
    aria-hidden="true"
    fill
    sizes="155px"
    unoptimized
    preload
  />;

  if (trackingMode === "page") {
    return <span ref={root} className={`${styles.root} ${styles.passive}`} data-twin-dog data-state={state}
      data-render-count="0" aria-hidden="true">{still}</span>;
  }

  return (
    <span
      ref={root}
      className={styles.root}
      data-twin-dog
      data-state={state}
      data-render-count="0"
      role="button"
      aria-label="问这笔商机"
      title="点击打开聊天，拖动或用方向键旋转"
      aria-busy={state === "loading" ? "true" : undefined}
      tabIndex={0}
      onKeyDown={(event) => {
        root.current?.removeAttribute("data-pointer-focus");
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (!event.repeat) launchChat();
        } else onKeyDown(event);
      }}
      onBlur={() => root.current?.removeAttribute("data-pointer-focus")}
      onClick={event => {
        if (event.detail === 0 || (tap.current && !tap.current.moved)) launchChat();
        tap.current = null;
      }}
      onPointerMove={event => {
        if (tap.current && Math.hypot(event.clientX - tap.current.x, event.clientY - tap.current.y) > 6) {
          tap.current.moved = true;
        }
      }}
      onPointerCancel={() => { tap.current = null; }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        tap.current = { x: event.clientX, y: event.clientY, moved: false };
        if (state === "ready") {
          root.current?.setAttribute("data-pointer-focus", "true");
          root.current?.focus({ preventScroll: true });
        }
      }}
    >
      {still}
    </span>
  );
}
