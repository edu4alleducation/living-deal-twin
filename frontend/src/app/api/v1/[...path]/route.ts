import { fixtureResponse } from "@/lib/product-api/fixtures";
export const dynamic = "force-dynamic";
type Context = {
    params: Promise<{
        path: string[];
    }>;
};
async function handle(request: Request, context: Context) {
    const { path } = await context.params;
    if (process.env.PRODUCT_API_MODE === "fixtures") {
        if (process.env.VERCEL)
            return Response.json({ error: { code: "configuration_error", message: "Local fixture mode is not available on this deployment.", details: {}, request_id: crypto.randomUUID() } }, { status: 503 });
        return fixtureResponse(request, path);
    }
    if (path.some((segment) => segment === "." || segment === ".." || /[\\/]/.test(segment))) {
        return new Response(null, { status: 400 });
    }
    if (path[0] === "auth" && path[1] === "local" && (
        process.env.WEB_LOCAL_SIGN_IN !== "true"
        || process.env.VERCEL
        || process.env.NODE_ENV !== "development"
    )) return new Response(null, { status: 404 });
    try {
        const base = (process.env.API_BASE_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
        const target = new URL(base + "/api/v1/" + path.map(encodeURIComponent).join("/"));
        const publicUrl = new URL(request.url);
        target.search = publicUrl.search;
        const headers = new Headers();
        for (const key of ["accept", "content-type", "cookie", "authorization", "origin", "sec-fetch-site", "x-csrf-token", "idempotency-key", "if-none-match"]) {
            const value = request.headers.get(key);
            if (value)
                headers.set(key, value);
        }
        if (path[0] === "auth" && path[1] === "feishu") {
            headers.set("X-Workspace-Web-Origin", publicUrl.origin);
        }
        const read = ["GET", "HEAD"].includes(request.method);
        const evaluatesReport = request.method === "POST" && path.length === 5 &&
            path[0] === "deals" && path[2] === "requirements" && path[4] === "evaluate-document";
        const evaluatesWorkspacePdf = request.method === "POST" && (
            (path[0] === "files" && path.length === 1) || (path[0] === "workspace" && path[1] === "records")
        );
        const timeout = read || evaluatesReport || evaluatesWorkspacePdf ? 60_000 : 20_000;
        const response = await fetch(target, { method: request.method, headers, body: read ? undefined : await request.arrayBuffer(), redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(timeout) });
        const output = new Headers(response.headers);
        for (const key of ["content-encoding", "content-length", "transfer-encoding", "connection"])
            output.delete(key);
        output.delete("set-cookie");
        for (const cookie of response.headers.getSetCookie()) output.append("Set-Cookie", cookie);
        output.set("Cache-Control", "no-store");
        output.set("X-Data-Source", "backend");
        return new Response(response.body, { status: response.status, headers: output });
    }
    catch {
        return Response.json({ error: { code: "provider_unavailable", message: "暂时无法连接业务服务，请稍后重试。", details: {}, request_id: crypto.randomUUID() } }, { status: 503, headers: { "Cache-Control": "no-store", "X-Data-Source": "backend" } });
    }
}
export { handle as GET, handle as POST, handle as PATCH, handle as PUT, handle as DELETE };
