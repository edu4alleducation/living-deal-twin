import type { Metadata } from "next";

export const metadata: Metadata = { title: "访客预览 · 知球" };

export default function PreviewLayout({ children }: { children: React.ReactNode }) {
  return children;
}
