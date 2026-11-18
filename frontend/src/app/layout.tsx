import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "商机分身 · Living Deal Twin",
  description: "知己知彼，出海有底",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
