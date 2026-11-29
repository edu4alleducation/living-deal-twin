import { TwinsWorkspace } from "@/components/twins-workspace";
import { WorkspaceShell } from "@/components/app-shell";
import { Suspense } from "react";

export default function TwinsPage() {
  return <WorkspaceShell active="/twins"><Suspense><TwinsWorkspace /></Suspense></WorkspaceShell>;
}
