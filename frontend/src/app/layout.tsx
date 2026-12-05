import type { Metadata } from "next";
import { WorkspaceChatHost } from "@/components/workspace-chat-host";
import { NavigationProvider } from "@/components/navigation-state";
import { CompliancePageHost } from "@/components/compliance-page-host";
import "./globals.css";
import "./motion.css";

export const metadata: Metadata = {
  title: "知球",
  description: "把每个海外机会整理成可验证、可协作的判断空间。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      {/* Extensions such as Grammarly add body attributes before hydration.
          Tolerate those attributes only; descendants keep hydration checks. */}
      <body suppressHydrationWarning><NavigationProvider><WorkspaceChatHost>{children}<CompliancePageHost /></WorkspaceChatHost></NavigationProvider></body>
    </html>
  );
}
