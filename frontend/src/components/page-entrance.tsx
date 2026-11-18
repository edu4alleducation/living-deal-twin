"use client";

import { useState, type ReactNode } from "react";

import { LoadingBlock } from "@/components/ui";

/** Reveal the first complete page once; later filters keep their controls mounted. */
export function PageEntrance({ ready, children }: { ready: boolean; children: ReactNode }) {
  const [hasEntered, setHasEntered] = useState(ready);
  if (ready && !hasEntered) setHasEntered(true);

  if (!ready && !hasEntered) return <LoadingBlock lines={5} />;
  return <div className="motion-page-cohort">{children}</div>;
}
