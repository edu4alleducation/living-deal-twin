"use client";

import { createContext, useContext, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";

type NavigationState = { pinned: boolean; setPinned: Dispatch<SetStateAction<boolean>> };
const NavigationContext = createContext<NavigationState | null>(null);

export function NavigationProvider({ children }: { children: ReactNode }) {
  const [pinned, setPinned] = useState(false);
  const value = useMemo(() => ({ pinned, setPinned }), [pinned]);
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigationState() {
  const state = useContext(NavigationContext);
  if (!state) throw new Error("Workspace navigation requires NavigationProvider.");
  return state;
}
