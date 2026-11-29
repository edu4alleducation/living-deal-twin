import { WorkspaceShell } from "@/components/app-shell";
import { FilesWorkspace } from "./workspace";

export default function FilesPage() {
  return <WorkspaceShell active="/files" title="文件"><FilesWorkspace /></WorkspaceShell>;
}
