"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";
import { isGuestPreviewPath, workspaceHref } from "@/lib/guest-preview";

export default function WorkspaceLink({ href, ...props }: ComponentProps<typeof Link>) {
  const pathname = usePathname();
  return <Link {...props} href={typeof href === "string" ? workspaceHref(href, isGuestPreviewPath(pathname)) : href} />;
}
