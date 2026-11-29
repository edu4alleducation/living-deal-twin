"use client";

import { createContext, useContext, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";

type NavigationState = { pinned: boolean; setPinned: Dispatch<SetStateAction<boolean>>; homeVersion: number; resetHome: () => void };
const NavigationContext = createContext<NavigationState | null>(null);

export function NavigationProvider({ children }: { children: ReactNode }) {
  const [pinned, setPinned] = useState(false);
  const [homeVersion, setHomeVersion] = useState(0);
  const value = useMemo(() => ({
    pinned, setPinned, homeVersion, resetHome: () => setHomeVersion(version => version + 1),
  }), [pinned, homeVersion]);
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigationState() {
  const state = useContext(NavigationContext);
  if (!state) throw new Error("Workspace navigation requires NavigationProvider.");
  return state;
}
