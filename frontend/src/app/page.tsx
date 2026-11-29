import { Suspense } from "react";
import { WorkspaceShell } from "@/components/app-shell";
import { ChatHome } from "@/components/chat-home";

export default function HomePage() {
  return <WorkspaceShell active="/">
    <Suspense fallback={<p role="status">正在加载知球…</p>}><ChatHome /></Suspense>
  </WorkspaceShell>;
}
