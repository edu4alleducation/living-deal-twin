import { TwinsWorkspace } from "@/components/twins-workspace";
import { WorkspaceShell } from "@/components/app-shell";

export default function TwinsPage() {
  return <WorkspaceShell active="/twins" title="商机分身"><TwinsWorkspace /></WorkspaceShell>;
}
