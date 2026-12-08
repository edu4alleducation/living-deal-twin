import { guestPreviewActive, workspaceApiPath } from "@/lib/guest-preview";
import type { CompanyFileCategory, FileTarget, SavedChat, WorkspaceFile, WorkspaceFileList, WorkspaceFolder } from "./workspace-files";
import { defaultReadPolicy, readCache, readKey } from "./read-cache";
import type { components } from "@/lib/generated/api";
import type { ComplianceEdits, CompliancePdfPreview, RecordEdits, RecordReview, ReviewKind, WorkspaceRecord, WorkspaceRecordKind } from "./workspace-records";
import type { ComplianceLibraryItem, ComplianceSearchParams, ComplianceSearchResult, ComplianceFilters, ComplianceReferenceSearchParams, ComplianceReferenceSaveResult } from "./compliance-types";
import type { Industry, MarketCatalog } from "@/app/compliance/catalog";
import { backendActivity, backendCompany, backendCompanyDetail, backendDeal, backendDealListItem, backendJob, backendJobAccepted } from "./backend";
import type { Session, Page, CountedPage, DealListItem, DealListStage, DealDetail, Evidence, Activity, CompanyDetail, CompanyList, CompanySummary, Knowledge, Claim, CompanyClaim, Subject, VersionedSubject, ReviewState, ClaimValue, Job, JobAccepted, Connection, Member, Role, FileAccess, UploadIntent, DocumentSummary, Stage, Lifecycle, DealPhase } from './types';
type Schemas = components["schemas"];

export class ApiError extends Error {
    constructor(public status: number, public code: string, message: string, public details: Record<string, unknown> = {}) { super(message); this.name = 'ApiError'; }
}
let csrfToken = '';
let authEpoch = 0;
let sessionPromise: Promise<Session> | null = null;
let source: 'fixtures' | 'backend' | null = null;
const observedJobs = new Map<string, string>();
export function getApiSource() { return source; }
// Keep client reads above the web proxy's 60-second upstream timeout; mutations retain a shorter budget.
const readResponseTimeoutMs = 65_000;
const mutationResponseTimeoutMs = 25_000;

// Deduplicate transport work. Completed, mapped reads use the scoped cache below.
const pendingReads = new Map<string, Promise<unknown>>();
let conversationRequest = 0;
const conversationVersions = new Map<string, { etag: string; revision?: number; request: number }>();
function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" || init.signal) return performRequest<T>(path, init);
    const key = JSON.stringify([path, [...new Headers(init.headers).entries()]]);
    const existing = pendingReads.get(key);
    if (existing) return existing as Promise<T>;
    const pending = performRequest<T>(path, init).finally(() => { if (pendingReads.get(key) === pending) pendingReads.delete(key); });
    pendingReads.set(key, pending);
    return pending;
}
async function performRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const guest = guestPreviewActive();
    if (guest && !["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase())) {
        throw new ApiError(405, "guest_read_only", "访客预览为只读。");
    }
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    if (typeof init.body === 'string')
        headers.set('Content-Type', 'application/json');
    if (init.method && !['GET', 'HEAD'].includes(init.method)) {
        if (!csrfToken && path !== '/session')
            await productApi.getSession();
        headers.set('X-CSRF-Token', csrfToken);
        headers.set('Idempotency-Key', crypto.randomUUID());
    }
    let response: Response;
    const requestEpoch = authEpoch;
    const method = init.method ?? "GET";
    const conversationRead = method === "GET" && /^\/chat\/conversations\/[^/?]+$/.test(path);
    const conversationSequence = conversationRead ? ++conversationRequest : 0;
    const evaluatesWorkspacePdf = method === "POST" && (path === "/files" || path.startsWith("/workspace/records/"));
    const responseTimeoutMs = ["GET", "HEAD"].includes(method) || evaluatesWorkspacePdf ? readResponseTimeoutMs : mutationResponseTimeoutMs;
    try {
        response = await fetch(workspaceApiPath(path), { ...init, headers, credentials: guest ? 'omit' : 'same-origin', cache: 'no-store', signal: init.signal ?? AbortSignal.timeout(responseTimeoutMs) });
    }
    catch {
        throw new ApiError(0, 'network_unavailable', '暂时无法连接业务服务，请重试。');
    }
    const hint = response.headers.get('X-Data-Source');
    if (hint === 'fixtures' || hint === 'backend')
        source = hint;
    if (conversationRead && requestEpoch === authEpoch && (response.ok || response.status === 304)) {
        // A full refresh may finish while an earlier conditional poll is still in flight.
        if (conversationSequence < (conversationVersions.get(path)?.request ?? 0)) {
            if (headers.has("If-None-Match")) return undefined as T;
        } else {
            const etag = response.headers.get("ETag");
            if (etag) {
                const value = response.headers.get("X-Deal-Revision");
                const revision = value !== null && /^\d+$/.test(value) ? Number(value) : undefined;
                conversationVersions.set(path, { etag, revision, request: conversationSequence });
            } else if (response.ok) conversationVersions.delete(path);
        }
        if (response.status === 304 && new Headers(init.headers).has("If-None-Match")) return undefined as T;
    }
    // Opening a conversation and translating an excerpt do not change deal data.
    const readOnlyPost = method === "POST" && (
        path === "/source-translations" || path === "/chat/conversations"
        || /^\/chat\/conversations\/[^/]+\/reopen$/.test(path)
    );
    if (response.ok && !["GET", "HEAD"].includes(method.toUpperCase()) && !readOnlyPost) {
        pendingReads.clear();
        conversationVersions.clear();
        readCache.invalidate();
    }
    if (response.status === 204)
        return undefined as T;
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
        if (response.status === 401 && requestEpoch === authEpoch) {
            authEpoch++;
            csrfToken = '';
            pendingReads.clear();
            conversationVersions.clear();
            readCache.setScope(null);
        }
        throw new ApiError(response.status, payload?.error?.code ?? 'request_failed', payload?.error?.message ?? '请求失败，请稍后重试。', payload?.error?.details ?? {});
    }
    if (payload === null)
        throw new ApiError(502, 'invalid_response', '业务服务返回的数据格式不正确。');
    return payload as T;
}
const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });
const id = encodeURIComponent;
function companyFilesPath(companyId: string, category?: CompanyFileCategory) {
    return `/files/company/${id(companyId)}${category ? `/${category}` : ""}`;
}
function query(values: Record<string, string | number | undefined>) { const params = new URLSearchParams(); for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== "")
        params.set(key, String(value)); return params.size ? '?' + params.toString() : ''; }
async function inBackendMode() {
    if (!csrfToken) await productApi.getSession();
    return source === "backend";
}

function complianceResult(result: ComplianceSearchResult): ComplianceSearchResult {
    if (!Array.isArray(result.items)
        || !Number.isInteger(result.total) || result.total < 0
        || !Number.isInteger(result.page) || result.page < 1
        || !Number.isInteger(result.page_size) || result.page_size < 1
        || result.items.some(item => !item || typeof item.id !== "string" || typeof item.title !== "string"
            || !Array.isArray(item.countries) || !Array.isArray(item.twins)
            || !Array.isArray(item.products) || !Array.isArray(item.companies) || !Array.isArray(item.sources)
            || typeof item.in_workspace !== "boolean")) {
        throw new ApiError(502, "invalid_response", "合规资料服务返回的数据格式不正确，请重试。");
    }
    return result;
}

function readClaims(subject: Subject & { type: "company" }, status?: ReviewState): Promise<Page<CompanyClaim>>;
function readClaims(subject: Subject, status?: ReviewState): Promise<Page<Claim>>;
function readClaims(subject: Subject, status?: ReviewState): Promise<Page<CompanyClaim>> {
    return request<Page<CompanyClaim>>('/claims' + query({ subject_type: subject.type, subject_id: subject.id, status }));
}

const uncachedProductApi = {
    listSavedChats: () => request<SavedChat[]>("/chat/conversations"),
    renameSavedChat: (chatId: string, title: string) => request<SavedChat>(`/chat/conversations/${id(chatId)}`, json("PATCH", { title })),
    deleteSavedChat: (chatId: string) => request<void>(`/chat/conversations/${id(chatId)}`, { method: "DELETE" }),
    reopenChat: (chatId: string) =>
        request<Schemas["ConversationFeed"]>(`/chat/conversations/${id(chatId)}/reopen`, { method: "POST" }),
    listWorkspaceFiles: (folderId?: string) =>
        request<WorkspaceFileList>("/files" + query({ folder_id: folderId })),
    getWorkspaceFile: (fileId: string) =>
        request<WorkspaceFile>(`/files/${id(fileId)}`),
    async readWorkspacePdf(file: Pick<WorkspaceFile, "id" | "filename">): Promise<File> {
        let response: Response;
        try {
            response = await fetch(workspaceApiPath(`/files/${id(file.id)}/download`), {
                credentials: guestPreviewActive() ? "omit" : "same-origin", cache: "no-store", headers: { Accept: "application/pdf" },
                signal: AbortSignal.timeout(readResponseTimeoutMs),
            });
        } catch {
            throw new ApiError(0, "network_unavailable", "暂时无法读取文件，请重试。");
        }
        if (!response.ok) {
            const payload = await response.json().catch(() => null);
            throw new ApiError(response.status, payload?.error?.code ?? "file_unavailable", payload?.error?.message ?? "此文件暂时无法读取，请重新选择。");
        }
        const content = await response.blob();
        return new File([content], file.filename, { type: "application/pdf" });
    },
    getWorkspaceFolderPath: (folderId: string) =>
        request<WorkspaceFolder[]>(`/files/folders/${id(folderId)}/path`),
    listCompanyWorkspaceFiles: (companyId: string, category?: CompanyFileCategory) =>
        request<WorkspaceFileList>(companyFilesPath(companyId, category)),
    ensureCompanyWorkspaceFolder: (companyId: string, category?: CompanyFileCategory) =>
        request<WorkspaceFolder>(companyFilesPath(companyId, category), { method: "PUT" }),
    createWorkspaceFolder: (name: string, parentId: string | null) =>
        request<WorkspaceFolder>("/files/folders", json("POST", { name, parent_id: parentId })),
    uploadWorkspaceFile(file: File, folderId: string | null) {
        const body = new FormData();
        body.set("file", file);
        if (folderId) body.set("folder_id", folderId);
        return request<WorkspaceFile>("/files", { method: "POST", body });
    },
    moveWorkspaceFile: (fileId: string, folderId: string | null) =>
        request<WorkspaceFile>(`/files/${id(fileId)}`, json("PATCH", { folder_id: folderId })),
    linkWorkspaceFile: (fileId: string, target: FileTarget) =>
        request<WorkspaceFile>(`/files/${id(fileId)}/links`, json("PUT", target)),
    applyWorkspaceFile: (fileId: string, dealId: string, requirementId: string, revision: number) =>
        request<WorkspaceFile>(`/files/${id(fileId)}/apply-evidence`, json("POST", {
            deal_id: dealId, requirement_id: requirementId, base_revision: revision,
        })),
    assessWorkspaceEnquiry: (fileId: string) =>
        request<WorkspaceFile>(`/files/${id(fileId)}/assess-enquiry`, { method: "POST" }),
    approveWorkspaceEnquiry: (fileId: string, title: string) =>
        request<WorkspaceFile>(`/files/${id(fileId)}/approve-enquiry`, json("POST", { title })),

    getChatFeishu: () => request<Schemas["FeishuChatConnection"]>("/chat/feishu"),
    setChatFeishu: (connected: boolean) =>
        request<Schemas["FeishuChatConnection"]>("/chat/feishu", json("PUT", { connected })),
    getChatFeishuDeal: (dealId: string) =>
        request<Schemas["FeishuDealState"]>(`/chat/feishu/deals/${id(dealId)}`),
    confirmChatLead: (threadId: string, position: number) =>
        request<Schemas["ConversationFeed"]>(`/chat/conversations/${id(threadId)}/lead-proposals/${position}/confirm`, { method: "POST" }),
    confirmChatAction: (threadId: string, position: number) =>
        request<Schemas["ConversationFeed"]>(`/chat/conversations/${id(threadId)}/workspace-actions/${position}/confirm`, { method: "POST" }),
    confirmChatEnquiry: (threadId: string, position: number) =>
        request<Schemas["ConversationFeed"]>(`/chat/conversations/${id(threadId)}/attachments/${position}/confirm-enquiry`, { method: "POST" }),
    openConversation: (dealId: string | null) =>
        request<Schemas["ConversationFeed"]>("/chat/conversations", json("POST", { deal_id: dealId })),
    restartHomeConversation: () =>
        request<Schemas["ConversationFeed"]>("/chat/conversations/new-home", { method: "POST" }),
    getConversation: (threadId: string, before?: number) =>
        request<Schemas["ConversationFeed"]>(`/chat/conversations/${id(threadId)}` + query({ before })),
    async pollConversation(threadId: string, dealId?: string | null) {
        const path = `/chat/conversations/${id(threadId)}`;
        const version = conversationVersions.get(path);
        const feed = await request<Schemas["ConversationFeed"] | undefined>(path,
            version ? { headers: { "If-None-Match": version.etag } } : {});
        let revision = conversationVersions.get(path)?.revision;
        // Preserve refreshes when talking to an older backend or local fixtures.
        if (dealId && revision === undefined) revision = (await request<{ revision: number }>(
            `/deals/${id(dealId)}/revision`).catch(() => undefined))?.revision;
        if (dealId && revision !== undefined) invalidateOlderDealReads(dealId, revision);
        return { feed, revision };
    },
    getConversationTaskGuidance: (threadId: string, task: string, signal?: AbortSignal) =>
        request<Schemas["TaskGuidance"]>(
            `/chat/conversations/${id(threadId)}/task-guidance` + query({ task }), { signal }),
    sendConversationMessage(threadId: string, requestId: string, text: string, file: File | null, action: "message" | "report_delay" | "delivery_help" | "quick_question" = "message", task?: string, releaseNumber?: number) {
        const body = new FormData();
        body.set("request_id", requestId);
        body.set("text", text);
        if (task) body.set("task", task);
        if (releaseNumber !== undefined) body.set("release_number", String(releaseNumber));
        body.set("action", action);
        const path = `/chat/conversations/${id(threadId)}/messages`;
        if (file) {
            body.set("file", file);
            return submitChatUpload(threadId, path, body, requestId, 1);
        }
        return request<Schemas["ConversationFeed"]>(path, { method: "POST", body });
    },
    sendEvidenceBatch(threadId: string, requestId: string, text: string, totalFiles: number, offset: number, files: File[]) {
        const body = new FormData();
        body.set("request_id", requestId);
        body.set("total_files", String(totalFiles));
        body.set("offset", String(offset));
        if (offset === 0) body.set("text", text);
        for (const file of files) body.append("files", file);
        const path = `/chat/conversations/${id(threadId)}/messages/batch`;
        return offset + files.length === totalFiles
            ? submitChatUpload(threadId, path, body, requestId, totalFiles)
            : request<Schemas["ConversationFeed"]>(path, { method: "POST", body });
    },
    getInvestigations: (dealId: string) =>
        request<Schemas["InvestigationList"]>(`/deals/${id(dealId)}/investigations`),
    startInvestigation: (dealId: string, requirementId?: string) =>
        request<Schemas["InvestigationRun"]>(`/deals/${id(dealId)}/investigations`,
            json("POST", { requirement_id: requirementId ?? null })),
    replyToInvestigation: (dealId: string, runId: string, answer: string) =>
        request<Schemas["InvestigationRun"]>(`/deals/${id(dealId)}/investigations/${id(runId)}/reply`,
            json("POST", { answer })),
    searchCompliance: (params: ComplianceSearchParams = {}) =>
        request<ComplianceSearchResult>("/compliance/library/search" + query(params)).then(complianceResult),
    getComplianceFilters: () => request<ComplianceFilters>("/compliance/library/filters"),
    searchComplianceReferences: (params: ComplianceReferenceSearchParams = {}) =>
        request<ComplianceSearchResult>("/compliance/library/references" + query({
            ...params, official: params.official ? "true" : undefined,
        })).then(complianceResult),
    addComplianceReference: (referenceId: string, twinIds: string[] = []) =>
        request<ComplianceReferenceSaveResult>("/compliance/library/references", json("POST", { reference_id: referenceId, twin_ids: twinIds })).then(result => {
            complianceResult({ items: [result.item], total: 1, page: 1, page_size: 1 });
            return result;
        }),
    updateComplianceLinks: (referenceId: string, twinIds: string[]) =>
        request<{ item: ComplianceReferenceSaveResult["item"] }>("/compliance/library/references/links", json("PUT", { reference_id: referenceId, twin_ids: twinIds })).then(result => {
            complianceResult({ items: [result.item], total: 1, page: 1, page_size: 1 });
            return result;
        }),
    async getCompanyRelationships(): Promise<{ items: Array<{ company: CompanySummary; deals: Array<Pick<DealListItem, "id" | "title">> }> }> {
        const result = await request<{ items: Array<{ company: CompanySummary; deals: Array<Pick<DealListItem, "id" | "title">> }> }>("/compliance/relationships");
        return { items: result.items.map(item => ({ ...item, company: source === "backend" ? backendCompany(item.company) : item.company })) };
    },
    getOfficialCompliancePdfs: () => request<Schemas["OfficialCompliancePdfsResponse"]>("/compliance/official-pdfs"),
    getComplianceCatalog: (market: string, industry: Industry) =>
        request<MarketCatalog>(`/compliance/${id(market)}/${id(industry)}`),
    resetDemo: (filesOnly: boolean) =>
        request<Schemas["WorkspaceResetResult"]>('/workspace/demo/reset', json('POST', {
            confirmation: '重置演示', files_only: filesOnly,
        })),
    resetWorkspace: (filesOnly: boolean) =>
        request<Schemas["WorkspaceResetResult"]>('/workspace/reset', json('POST', {
            confirmation: '清空工作区数据', files_only: filesOnly,
        })),
    getOnboarding: () => request<Schemas["OnboardingView"]>('/workspace/onboarding'),
    // A settings save merges against a new response, including when a display read is in flight.
    getFreshOnboarding: () => performRequest<Schemas["OnboardingView"]>('/workspace/onboarding'),
    uploadOnboardingDocument(file: File) {
        const form = new FormData();
        form.append("file", file);
        return request<Schemas["DraftFile"]>('/workspace/onboarding/documents', { method: "POST", body: form });
    },
    discardOnboardingDocument: (documentId: string) =>
        request<void>(`/workspace/onboarding/documents/${id(documentId)}`, { method: "DELETE" }),
    publishOnboarding: (profile: Schemas["PublishOnboarding"]) =>
        request<Schemas["OnboardingView"]>('/workspace/onboarding', json('POST', profile)),
    async saveWorkflowSettings(settings: Schemas["WorkflowSettings"]): Promise<Schemas["OnboardingView"]> {
        const view = await request<Schemas["OnboardingView"]>('/workspace/onboarding/settings', json('PUT', settings));
        setApiRead("getOnboarding", [], view);
        return view;
    },
    getSession(): Promise<Session> {
        if (!sessionPromise) {
            const epoch = authEpoch;
            const pending = request<Session>('/session').then(result => {
                if (epoch !== authEpoch) throw new ApiError(401, 'session_changed', '登录状态已变更，请重新确认。');
                csrfToken = result.csrf_token;
                if (typeof window !== 'undefined' && result.user?.id && result.workspace?.id) {
                    const scope = JSON.stringify([source, result.workspace.id, result.user.id, result.role, [...result.capabilities].sort()]);
                    if (readCache.getScope() && readCache.getScope() !== scope) { authEpoch++; pendingReads.clear(); conversationVersions.clear(); }
                    readCache.setScope(scope);
                }
                return result;
            }).finally(() => { if (sessionPromise === pending) sessionPromise = null; });
            sessionPromise = pending;
        }
        return sessionPromise;
    },
    listDeals: (filters: {
        q?: string;
        status?: Lifecycle;
        commercial_stage?: Stage;
        phase?: DealPhase;
        company_id?: string;
        country?: string;
        destination_country?: string;
        cursor?: string;
        limit?: number;
        include_home?: "true";
        include_home_activity?: "false";
        include_list_state?: "true";
        list_stage?: DealListStage;
    } = {}): Promise<CountedPage<DealListItem> & { homeActivity?: { dealId: string; activity: Activity }[] }> => {
        const path = '/deals' + query(filters);
        return request<Schemas["TwinListResponse"] | CountedPage<DealListItem>>(path).then(result => {
            if (source !== "backend") return result as CountedPage<DealListItem>;
            const page = result as Schemas["TwinListResponse"];
            return {
                items: page.items.map(backendDealListItem),
                next_cursor: page.next_cursor ?? null,
                total: page.total,
                homeActivity: page.home_activity?.map(
                    event => ({ dealId: event.deal_id, activity: backendActivity(event.activity) }),
                ),
            };
        });
    },
    async getDeal(dealId: string): Promise<DealDetail> {
        const result = await request<Schemas["DealDetail"] | DealDetail>('/deals/' + id(dealId) + '?include_activity=false');
        return source === "backend" ? backendDeal(result as Schemas["DealDetail"]) : result as DealDetail;
    },
    getQuoteCatalogue: (companyId: string) => request<Schemas["Catalogue"]>(`/companies/${id(companyId)}/quote-catalogue`),
    saveQuotePrice: (companyId: string, body: Schemas["PriceChange"]) =>
        request<Schemas["Catalogue"]>(`/companies/${id(companyId)}/quote-catalogue/price`, json("PUT", body)),
    saveQuoteLogo: (companyId: string, revision: string, file: File) => {
        const body = new FormData();
        body.set("revision", revision);
        body.set("file", file);
        return request<Schemas["Catalogue"]>(`/companies/${id(companyId)}/quote-catalogue/logo`, { method: "PUT", body });
    },
    getSellerQuote: (dealId: string) => request<Schemas["SalesOffer"]>(`/deals/${id(dealId)}/seller-quote`),
    generateSellerQuotePreview: (dealId: string, language: string, revision: number) =>
        request<Schemas["QuotePreviewLayout"]>(`/deals/${id(dealId)}/seller-quote/preview-layout/${id(language)}`,
            json("POST", { base_revision: revision })),
    saveSellerQuote: (dealId: string, body: Schemas["SaveSalesQuote"]) =>
        request<Schemas["SalesOffer"]>(`/deals/${id(dealId)}/seller-quote`, json("PUT", body)),
    verifySellerQuoteChecks: (dealId: string, revision: number) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/seller-quote/verify`, json("POST", { base_revision: revision })),
    issueSellerQuote: (dealId: string, revision: number) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/seller-quote/issue`, json("POST", { base_revision: revision })),
    approveExternalQuote: (dealId: string, revision: number, documentId: string) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/seller-quote/external`,
            json("POST", { base_revision: revision, document_id: documentId })),
    getDeliveryPreparation: (dealId: string, releaseNumber?: number) =>
        request<Schemas["DeliveryPreparation"]>(`/deals/${id(dealId)}/delivery/preparation${query({ release_number: releaseNumber })}`),
    previewPackingSheet: (dealId: string, releaseNumber: number | undefined, file: File) => {
        const body = new FormData();
        body.set("file", file);
        return request<Schemas["ShipmentPackage-Output"][]>(`/deals/${id(dealId)}/delivery/preparation/packing-sheet${query({ release_number: releaseNumber })}`, { method: "POST", body });
    },
    saveInspectionChecklist: (dealId: string, body: Schemas["InspectionPreparationEdit"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/preparation/inspection`, json("PUT", body)),
    saveDispatchPreparation: (dealId: string, body: Schemas["DispatchPreparationEdit"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/preparation/dispatch`, json("PUT", body)),
    getBuyerAcceptanceDate: (dealId: string, documentId: string) =>
        request<Schemas["BuyerAcceptanceDate"]>(`/deals/${id(dealId)}/documents/${id(documentId)}/buyer-acceptance-date`),
    getDelivery: (dealId: string) => request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery`),
    getHomeAttention(dealIds: string[]) {
        const params = new URLSearchParams(dealIds.map(dealId => ["deal_ids", dealId]));
        return request<Schemas["HomeAttentionState"][]>(`/delivery/home-attention?${params}`);
    },
    decideDelivery: (dealId: string, body: Schemas["QuoteDecision"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/decision`, json("POST", body)),
    configureDeliveryReleases: (dealId: string, body: Schemas["ReleaseScheduleSetup"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/releases`, json("POST", body)),
    completeDelivery: (dealId: string, body: Schemas["DeliveryCompletion"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/complete`, json("POST", body)),
    acceptDeliveryRisk: (dealId: string, body: Schemas["RiskDecision"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/risk`, json("POST", body)),
    approveScreening: (dealId: string, body: Schemas["ScreeningApproval"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/screening/approve`, json("POST", body)),
    decideComplianceDiscovery: (dealId: string, body: Schemas["ComplianceDiscoveryDecision"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/compliance/discovery`, json("POST", body)),
    submitTradeEvidence(dealId: string, check: Schemas["TradeReviewItem"]["key"], revision: number, file: File) {
        const body = new FormData();
        body.set("file", file);
        body.set("base_revision", String(revision));
        return request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/trade/${check}/evidence`, {
            method: "POST", body,
        });
    },
    decideTradeEvidence: (dealId: string, check: Schemas["TradeReviewItem"]["key"], body: Schemas["TradeDecision"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/trade/${check}/decision`, json("POST", body)),
    getBuyerRegistrationPreview: (dealId: string, documentId: string) =>
        request<Schemas["BuyerRegistrationPreview"]>(
            `/deals/${id(dealId)}/delivery/trade/counterparty_identity/evidence/${id(documentId)}/preview`,
        ),
    getShipmentTradePreview: (dealId: string, check: "market_import" | "market_export", documentId: string) =>
        request<Schemas["ShipmentTradePreview"]>(
            `/deals/${id(dealId)}/delivery/trade/${check}/evidence/${id(documentId)}/preview`,
        ),
    previewDelivery: (dealId: string, body: Schemas["DeliveryPlanEdit"]) =>
        request<Schemas["SharedSchedule"]>(`/deals/${id(dealId)}/delivery/preview`, json("POST", body)),
    updateDelivery: (dealId: string, body: Schemas["DeliveryPlanEdit"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery`, json("PUT", body)),
    decideRecovery: (dealId: string, body: Schemas["RecoveryDecision"]) =>
        request<Schemas["SharedSchedule"]>(`/deals/${id(dealId)}/delivery/recovery`, json("POST", body)),
    getSchedule: () => request<Schemas["SharedSchedule"]>("/delivery/schedule"),
    translateSource: (excerpt: string) => request<{ translation_zh: string }>(
        "/source-translations", json("POST", { excerpt })),
    recordDeliveryActual: (dealId: string, body: Schemas["ActualDeliveryUpdate"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/actual`, json("POST", body)),
    updateCarrierEta: (dealId: string, body: Schemas["CarrierEtaUpdate"]) =>
        request<Schemas["DeliveryCase"]>(`/deals/${id(dealId)}/delivery/carrier-eta`, json("PUT", body)),
    researchDeliveryAction: (dealId: string, topic: "inspection_failed" | "carrier_changed" | "not_ready" | "arrival_delayed" | "receipt_issue") =>
        request<Schemas["DeliveryResearch"]>(`/deals/${id(dealId)}/delivery/research` + query({ topic })),
    updateAvailabilityDay: (body: Schemas["AvailabilityDayEdit"]) =>
        request<Schemas["SharedSchedule"]>("/delivery/availability-day", json("PUT", body)),
    updateWorkingHours: (body: Schemas["WorkingHoursEdit"]) =>
        request<Schemas["SharedSchedule"]>("/delivery/working-hours", json("PUT", body)),
    async updateDeal(dealId: string, body: {
        base_revision: number;
        title?: string;
        commercial_stage?: Stage;
        status?: Lifecycle;
    }): Promise<DealDetail> {
        const path = '/deals/' + id(dealId);
        const init = json('PATCH', body);
        return await inBackendMode() ? backendDeal(await request<Schemas["DealDetail"]>(path, init)) : request<DealDetail>(path, init);
    },
    async getEvidence(dealId: string, evidenceId: string): Promise<Evidence> {
        const path = `/deals/${id(dealId)}/evidence/${id(evidenceId)}`;
        const result = await request<Schemas["EvidenceDetail"] | Evidence>(path);
        return source === "backend" ? { ...result, language: null, translation_zh: null, highlight_verified: false } : result as Evidence;
    },
    async getDealRevision(dealId: string): Promise<{ revision: number }> {
        const result = await request<{ revision: number }>(`/deals/${id(dealId)}/revision`);
        invalidateOlderDealReads(dealId, result.revision);
        return result;
    },
    async getActivity(dealId: string, cursor?: string): Promise<Page<Activity>> {
        const result = await request<{ items: Schemas["ActivityResponse"][]; next_cursor: string | null } | Page<Activity>>(`/deals/${id(dealId)}/activity` + query({ cursor, limit: 25 }));
        return source === "backend" ? { items: result.items.map(event => backendActivity(event as Schemas["ActivityResponse"])), next_cursor: result.next_cursor } : result as Page<Activity>;
    },
    async listCompanies({ includeCountries, ...filters }: { q?: string; cursor?: string; limit?: number; country?: string; includeCountries?: boolean } = {}): Promise<CompanyList> {
        const path = '/companies' + query({ ...filters, include_countries: includeCountries ? "true" : undefined });
        const result = await request<Schemas["CompanyList"] | CompanyList>(path);
        if (source !== "backend") return result as CompanyList;
        return {
            items: result.items.map(company => ({
                ...backendCompany(company),
                linked_deal_count: company.linked_deal_count ?? null,
                active_deal_count: company.active_deal_count ?? null,
                linked_products: company.linked_products ?? [],
            })),
            next_cursor: result.next_cursor ?? null,
            total: result.total,
            countries: result.countries ?? null,
        };
    },
    getSharedEvidence: (subject: { type: 'company' | 'product'; id: string }, evidenceId: string) => request<Evidence>('/evidence/' + id(evidenceId) + query({ subject_type: subject.type, subject_id: subject.id })),
    async getCompany(companyId: string): Promise<CompanyDetail> {
        const path = '/companies/' + id(companyId);
        const result = await request<Schemas["CompanyDetail"] | CompanyDetail>(path);
        return source === "backend" ? backendCompanyDetail(result as Schemas["CompanyDetail"]) : result as CompanyDetail;
    },
    getKnowledge: () => request<Knowledge>('/knowledge'),
    getClaims: readClaims,
    async getDocuments(subject: Subject): Promise<Page<DocumentSummary>> {
        const path = '/documents' + query({ subject_type: subject.type, subject_id: subject.id });
        const result = await request<Page<Schemas["ProductDocumentVersion"]> | Page<DocumentSummary>>(path);
        if (subject.type !== "product" || source !== "backend") return result as Page<DocumentSummary>;
        const backendResult = result as Page<Schemas["ProductDocumentVersion"]>;
        return {
            items: backendResult.items.map(row => ({
                id: row.id, title: row.filename, subject, updated_at: row.created_at,
                latest_version: {
                    id: row.id, version_no: row.version, file_name: row.filename,
                    content_type: "application/pdf", parse_state: "ready", size_bytes: null,
                    source_snapshot_id: row.id,
                    provenance: {
                        source_snapshot_id: row.id, source_system: "product_document",
                        retrieved_at: row.created_at, provenance: "provided",
                    },
                },
            })),
            next_cursor: result.next_cursor,
        };
    },
    async saveProductDocument(productId: string, file: File): Promise<Schemas["ProductDocumentVersion"]> {
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.name.normalize("NFC")));
        const documentKey = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
        const form = new FormData();
        form.set("file", file);
        return request(`/knowledge/products/${id(productId)}/documents/${documentKey}`, { method: "PUT", body: form });
    },
    async getJob(jobId: string): Promise<Job> {
        const path = '/jobs/' + id(jobId);
        const result = await request<Schemas["JobStatus"] | Job>(path);
        const job = source === "backend" ? backendJob(result as Schemas["JobStatus"]) : result as Job;
        if (["needs_review", "succeeded", "failed"].includes(job.status) && observedJobs.get(jobId) !== job.status) { pendingReads.clear(); readCache.invalidate(); }
        observedJobs.set(jobId, job.status);
        if (observedJobs.size > 100) observedJobs.delete(observedJobs.keys().next().value!);
        return job;
    },
    async refreshDeal(dealId: string, revision: number): Promise<JobAccepted> {
        const path = `/deals/${id(dealId)}/refresh`;
        const init = json('POST', { base_revision: revision });
        return await inBackendMode() ? backendJobAccepted(await request<Schemas["UpdatedTwin"]>(path, init)) : request<JobAccepted>(path, init);
    },
    async reviewDealDocument(dealId: string, documentId: string, revision: number, decision: "accept" | "reject", referenceId?: string, units?: number, reason?: string): Promise<JobAccepted> {
        const path = `/deals/${id(dealId)}/documents/${id(documentId)}/review`;
        const result = await request<Schemas["UpdatedTwin"]>(path, json("POST", {
            base_revision: revision, decision, reference_id: referenceId, units, reason,
        }));
        return backendJobAccepted(result);
    },
    reviewClaim: (claimId: string, subject: VersionedSubject, decision: 'accept' | 'reject', reason: string) => request<JobAccepted>(`/claims/${id(claimId)}/review`, json('POST', { subject, decision, reason })),
    correctClaim: (claimId: string, subject: VersionedSubject, replacement: ClaimValue, evidenceIds: string[], reason: string) => request<Claim>(`/claims/${id(claimId)}/corrections`, json('POST', { subject, replacement, evidence_ids: evidenceIds, reason })),
    async reviewRequirement(dealId: string, requirementId: string, body: Schemas["RequirementReviewRequest"]): Promise<DealDetail> {
        const path = `/deals/${id(dealId)}/requirements/${id(requirementId)}/review`;
        const init = json("POST", body);
        return await inBackendMode() ? backendDeal(await request<Schemas["DealDetail"]>(path, init)) : request<DealDetail>(path, init);
    },
    async resolveAction(dealId: string, actionId: string, revision: number, command: "acknowledge" | "dismiss", reason: string): Promise<DealDetail> {
        const path = `/deals/${id(dealId)}/actions/${id(actionId)}/resolve`;
        const init = json("POST", { base_revision: revision, command, reason });
        return await inBackendMode() ? backendDeal(await request<Schemas["DealDetail"]>(path, init)) : request<DealDetail>(path, init);
    },
    async submitFeishuEvidence(dealId: string, file: File) {
        const form = new FormData();
        form.append("file", file);
        return request<Schemas["FeishuUploadQueued"]>(`/deals/${id(dealId)}/feishu-evidence`, { method: "POST", body: form });
    },
    getFeishuUploadReceipt: (dealId: string, jobId: string) =>
        request<Schemas["FeishuUploadReceipt"]>(`/deals/${id(dealId)}/feishu-evidence/${id(jobId)}`),
    async evaluateRequirementDocument(dealId: string, requirementId: string, baseRevision: number, file: File): Promise<DealDetail> {
        const body = new FormData();
        body.append("file", file);
        body.append("base_revision", String(baseRevision));
        const path = `/deals/${id(dealId)}/requirements/${id(requirementId)}/evaluate-document`;
        return backendDeal(await request<Schemas["DealDetail"]>(path, { method: "POST", body, signal: AbortSignal.timeout(readResponseTimeoutMs) }));
    },
    async uploadDocument(input: {
        subject: VersionedSubject;
        file: File;
        actionId?: string;
        documentId?: string;
    }): Promise<JobAccepted> {
        if (await inBackendMode()) {
            if (input.subject.type !== "deal") {
                throw new ApiError(501, "shared_upload_unavailable", "共享资料上传尚未启用。");
            }
            const form = new FormData();
            form.append("file", input.file);
            form.append("base_revision", String(input.subject.base_revision));
            const result = await request<Schemas["UpdatedTwin"]>(
                `/deals/${id(input.subject.id)}/documents`, { method: "POST", body: form },
            );
            return backendJobAccepted(result);
        }
        const intent = await request<UploadIntent>('/documents/upload-intents', json('POST', { subject: input.subject, document_id: input.documentId ?? null, title: input.file.name, file_name: input.file.name, content_type: input.file.type || "application/pdf", size_bytes: input.file.size, action_id: input.actionId ?? null }));
        let response: Response;
        try {
            response = await fetch(intent.upload.url, { method: intent.upload.method, headers: intent.upload.headers, body: input.file, credentials: 'omit' });
        }
        catch {
            throw new ApiError(0, 'upload_failed', '文件上传中断，请重试。');
        }
        if (!response.ok)
            throw new ApiError(response.status, 'upload_failed', '文件未能上传，请重试。');
        return request<JobAccepted>(`/documents/${id(intent.document_id)}/versions/${id(intent.version_id)}/finalise`, json('POST', { upload_intent_id: intent.upload_intent_id, subject: input.subject }));
    },
    async getFile(versionId: string, dealId?: string): Promise<FileAccess> {
        if (dealId && await inBackendMode()) {
            return { url: workspaceApiPath(`/deals/${id(dealId)}/documents/${id(versionId)}/file`), expires_at: null, file_name: "", content_type: "application/pdf" };
        }
        return request<FileAccess>(`/document-versions/${id(versionId)}/file`);
    },
    getConnections: () => request<{
        items: Connection[];
    }>('/connections'),
    addResource: (connectionId: string, revision: number, type: 'chat' | 'document', externalId: string) => request<{
        connection: Connection;
        resource: Connection['resources'][number];
    }>(`/connections/${id(connectionId)}/resources`, json('POST', { base_revision: revision, resource_type: type, external_id: externalId })),
    setResource: (connectionId: string, resourceId: string, revision: number, enabled: boolean) => request<Connection>(`/connections/${id(connectionId)}/resources/${id(resourceId)}`, json('PATCH', { base_revision: revision, enabled })),
    getMembers: () => request<{
        items: Member[];
    }>('/members'),
    addMember: (feishuOpenId: string, role: Role) => request<Member>('/members', json('POST', { feishu_open_id: feishuOpenId, role })),
    updateMember: (memberId: string, revision: number, changes: {
        role?: Role;
        status?: 'active' | 'disabled';
    }) => request<Member>(`/members/${id(memberId)}`, json('PATCH', { base_revision: revision, ...changes })),
    async logout() {
        authEpoch++;
        sessionPromise = null;
        try { await request<void>('/session', { method: 'DELETE' }); }
        finally {
            csrfToken = '';
            pendingReads.clear();
            conversationVersions.clear();
            readCache.setScope(null);
        }
    },
};

function invalidateOlderDealReads(dealId: string, revision: number) {
    const detail = peekApiRead("getDeal", dealId);
    const delivery = peekApiRead("getDelivery", dealId);
    if ((detail && revision > detail.revision) || (delivery && revision > delivery.revision)) {
        pendingReads.clear();
        readCache.invalidate();
    }
}

// These are ordinary JSON reads only. Identity, revision probes, job polling and
// expiring download URLs deliberately bypass completed-response caching.
const cachedReadNames = [
    "listDeals", "getDeal", "getCompanyRelationships", "getComplianceCatalog", "getOfficialCompliancePdfs",
    "getDelivery", "getSchedule", "getActivity", "listCompanies", "getSharedEvidence",
    "getCompany", "getKnowledge", "getClaims", "getDocuments", "getEvidence", "getConnections",
    "getMembers", "getOnboarding", "searchCompliance", "getComplianceFilters", "searchComplianceReferences",
] as const satisfies readonly (keyof typeof uncachedProductApi)[];
export type CachedReadName = typeof cachedReadNames[number];
type ReadArgs<K extends CachedReadName> = Parameters<typeof uncachedProductApi[K]>;
type ReadResult<K extends CachedReadName> = Awaited<ReturnType<typeof uncachedProductApi[K]>>;
export function apiReadKey(name: CachedReadName, args: readonly unknown[]) { return readKey(name, args); }
function readPolicy(name: CachedReadName) {
    return name === "getComplianceCatalog" || name === "getOfficialCompliancePdfs" ? { freshFor: 5 * 60_000, retainFor: 30 * 60_000 }
        : name === "getSchedule" || name === "getDelivery" ? { ...defaultReadPolicy, freshFor: 15_000 }
        : defaultReadPolicy;
}
export function peekApiRead<K extends CachedReadName>(name: K, ...args: ReadArgs<K>): ReadResult<K> | undefined {
    if (typeof window === "undefined") return undefined;
    return readCache.peek<ReadResult<K>>(apiReadKey(name, args), readPolicy(name));
}
export function invalidateApiRead<K extends CachedReadName>(name: K, ...args: ReadArgs<K>) {
    pendingReads.clear();
    readCache.invalidate(apiReadKey(name, args), true);
}
export function setApiRead<K extends CachedReadName>(name: K, args: ReadArgs<K>, value: ReadResult<K>) {
    if (typeof window !== "undefined") readCache.put(apiReadKey(name, args), value);
}
// The upload may have committed before the client lost the response.
async function submitChatUpload(
    threadId: string, path: string, body: FormData, requestId: string, expectedFiles: number,
) {
    try {
        return await request<Schemas["ConversationFeed"]>(path, { method: "POST", body });
    } catch (error) {
        if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) {
            const feed = await request<Schemas["ConversationFeed"]>(
                `/chat/conversations/${id(threadId)}`,
                { signal: AbortSignal.timeout(8_000) },
            ).catch(() => undefined);
            if (feed) {
                const receipts = feed.items.filter(item => item.details?.upload_request_id === requestId);
                if (receipts.filter(item => item.role === "user").length === expectedFiles || receipts.some(item =>
                    item.role === "assistant" && Array.isArray(item.details?.attachment_positions)
                    && item.details.attachment_positions.length === expectedFiles
                )) return feed;
            }
        }
        throw error;
    }
}

export const productApi = { ...uncachedProductApi };
const readRegistry = productApi as unknown as Record<CachedReadName, (...args: unknown[]) => Promise<unknown>>;
for (const name of cachedReadNames) {
    const load = uncachedProductApi[name] as (...args: unknown[]) => Promise<unknown>;
    readRegistry[name] = (...args) => typeof window === "undefined" ? load(...args)
        : readCache.read(apiReadKey(name, args), () => load(...args), readPolicy(name));
}

export const workspaceRecordApi = {
    record: (kind: WorkspaceRecordKind, recordId: string) =>
        request<WorkspaceRecord>(`/workspace/records/${kind}/${id(recordId)}`),
    matches: (kind: WorkspaceRecordKind, key: string, manufacturerId?: string) =>
        request<{ items: WorkspaceRecord[] }>(`/workspace/records/${kind}/matches` + query(
            kind === "company" ? { name: key } : { sku: key, manufacturer_id: manufacturerId },
        )),
    async review(kind: ReviewKind, file: File) {
        const body = new FormData();
        body.set("file", file);
        body.set("private_draft", "true");
        const uploaded = await request<{ id: string }>("/files", { method: "POST", body });
        return workspaceRecordApi.reviewStored(kind, uploaded.id);
    },
    reviewStored: (kind: ReviewKind, fileId: string) =>
        request<RecordReview>("/workspace/records/review", json("POST", { kind, file_id: fileId })),
    files: (folderId?: string) =>
        request<{ files: Array<{ id: string; filename: string }>; folders: Array<{ id: string; name: string }> }>(
            "/files" + query({ folder_id: folderId }),
        ),
    save: (kind: WorkspaceRecordKind, body: RecordEdits) =>
        request<WorkspaceRecord>(`/workspace/records/${kind}`, json("POST", body)),
    compliance: (body: ComplianceEdits) =>
        request<ComplianceLibraryItem>("/workspace/records/compliance", json("POST", body)),
    previewCompliancePdf(file: File) {
        const body = new FormData();
        body.set("file", file);
        return request<CompliancePdfPreview>("/workspace/records/compliance/preview", { method: "POST", body });
    },
    saveCompliancePdf(file: File, details: { title: string; jurisdiction: string | null; description: string }) {
        const body = new FormData();
        body.set("file", file);
        body.set("title", details.title);
        if (details.jurisdiction) body.set("jurisdiction", details.jurisdiction);
        if (details.description) body.set("description", details.description);
        return request<ComplianceLibraryItem>("/workspace/records/compliance/pdf", { method: "POST", body });
    },
    createPartnerDeal: (companyId: string, lead: {
        submission_id: string;
        title: string;
        market: string;
        counterparty_name: string;
        counterparty_role: "buyer" | "distributor" | "partner";
    }, manufacturerId: string, productId?: string, workflowKey?: string) => request<{ id: string }>("/deals", json("POST", {
        lead, counterparty_company_id: companyId, manufacturer_company_id: manufacturerId,
        product_id: productId || undefined, workflow_key: workflowKey || undefined,
    })),
};
