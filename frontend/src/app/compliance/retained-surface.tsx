"use client";

import { WorkspaceShell } from "@/components/app-shell";
import { ComplianceWorkspace } from "./workspace";

export function ComplianceRetainedSurface({ scope, visible, mountWorkspace }: { scope: string | null; visible: boolean; mountWorkspace: boolean }) {
  return (
    <WorkspaceShell active="/compliance" enabled={visible}>
      {scope && mountWorkspace ? <ComplianceWorkspace visible={visible} /> : null}
    </WorkspaceShell>
  );
}
