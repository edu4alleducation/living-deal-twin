import type { Metadata } from "next";

import { WorkspaceShell } from "@/components/app-shell";
import { ComplianceWorkspace } from "./workspace";

export const metadata: Metadata = { title: "全球合规 · 商机分身" };

export default function CompliancePage() {
  return <WorkspaceShell active="/compliance"><ComplianceWorkspace /></WorkspaceShell>;
}
