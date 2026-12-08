import { guestRead } from "../../workspace-data";

export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  return guestRead((await params).path, new URL(request.url));
}
