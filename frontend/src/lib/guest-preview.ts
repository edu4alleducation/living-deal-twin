export function isGuestPreviewPath(pathname: string) {
  return pathname === "/preview" || pathname.startsWith("/preview/");
}

export function guestPreviewActive() {
  return typeof window !== "undefined" && isGuestPreviewPath(window.location.pathname);
}

export function workspaceHref(path: string, guest = guestPreviewActive()) {
  if (!guest || !path.startsWith("/") || path.startsWith("//") || path.startsWith("/preview") || path.startsWith("/sign-in")) return path;
  return path === "/" ? "/preview" : `/preview${path.startsWith("/?") ? path.slice(1) : path}`;
}

export function workspaceApiPath(path: string) {
  return (guestPreviewActive() ? "/preview/data" : "/api/v1") + path;
}
