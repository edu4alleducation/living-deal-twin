import { WorkspaceShell } from "@/components/app-shell";
import { HomeWorkspace } from "@/components/home-workspace";

export default function HomePage() {
  return <WorkspaceShell active="/"><HomeWorkspace /></WorkspaceShell>;
}
