"use client";

import type { ReactNode } from "react";

/** Keep the page shell mounted while section-local data settles. */
export function PageEntrance({ ready, children }: { ready: boolean; children: ReactNode }) {
  void ready;
  return <div className="motion-page-cohort">{children}</div>;
}
