"use client";

import { createContext, useContext, type ReactNode } from "react";

export const TwinDrawerReadyContext = createContext(true);

export function TwinDrawerReadyProvider({ ready, children }: { ready: boolean; children: ReactNode }) {
  return <TwinDrawerReadyContext.Provider value={ready}>{children}</TwinDrawerReadyContext.Provider>;
}

export function useTwinDrawerReady() {
  return useContext(TwinDrawerReadyContext);
}
