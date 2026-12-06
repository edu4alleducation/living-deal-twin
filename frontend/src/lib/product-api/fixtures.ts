import { dealPhase, sortOpenActions } from "@/lib/deal-presentation";
import { DEAL_LIST_STAGES } from "@/lib/deal-list-presentation";
import { regionCode } from "@/lib/display-format";
import 'server-only';
import type { Session, DealDetail, Knowledge, Claim, Connection, Member, Job, VersionedSubject, DocumentSummary, Activity, ClaimValue, CompanyDetail, CompanySummary, Evidence } from './types';
import type { components } from '../generated/api';
import type { Entry } from '@/app/compliance/catalog';
import type { ComplianceDocumentType } from './compliance-types';
import { complianceFilters, complianceReferenceFixture, normalizeComplianceCountry, searchComplianceFixtures, searchComplianceReferences, type ComplianceDealInput, type ComplianceDocumentLinks, type ComplianceFixtureParams } from './compliance-fixtures';
import { markets } from '@/app/compliance/markets';
import { addRecoveryReceipt, createScheduleFixture, deliveryView, fixedSlot, orderedSlots, reschedule, sameSlotList, scheduleView, type ScheduleFixtureState } from './schedule-fixtures';
import changed from '../../../../docs/api-examples/deal-requirement-change.json';
import updated from '../../../../docs/api-examples/deal-updated.json';
import knowledge from '../../../../docs/api-examples/knowledge.json';
import proposed from '../../../../docs/api-examples/claims-proposed.json';
import e200 from '../../../../docs/api-examples/evidence-200.json';
import e201 from '../../../../docs/api-examples/evidence-201.json';
import e202 from '../../../../docs/api-examples/evidence-202.json';
import e203 from '../../../../docs/api-examples/evidence-203.json';
import e204 from '../../../../docs/api-examples/evidence-204.json';
import industryCompliancePdfs from '../../../../backend/app/data/compliance-official-pdfs-industry.json';
import officialCompliancePdfs from '../../../../backend/app/data/compliance-official-pdfs.json';
import complianceBaselineData from '../../../../backend/app/data/compliance-baseline.json';
import marketAuthorities from '../../../../backend/app/data/compliance-market-authorities.json';

const complianceBaseline = complianceBaselineData as unknown as {
    reviewedOn: string;
    entries: Record<string, Entry[]>;
};
const officialPdfs = [
    ...officialCompliancePdfs,
    ...industryCompliancePdfs.flatMap(({ markets, ...pdf }) =>
        markets.map(market => ({ ...pdf, id: `${pdf.id}:${market}`, market }))),
];
const officialEntries = { ...complianceBaseline.entries };
for (const [market, reference] of Object.entries(marketAuthorities)) {
    const [publisher, url] = reference.source;
    const entry: Entry = { ...reference, source: [publisher, url], kind: 'customs' };
    for (const industry of ['machinery', 'electrical', 'textiles']) {
        const key = `${market}:${industry}`;
        officialEntries[key] = [...(officialEntries[key] ?? []), entry];
    }
}
for (const pdf of officialPdfs) for (const industry of pdf.industries) {
    const key = `${pdf.market}:${industry}`;
    officialEntries[key] = [...(officialEntries[key] ?? []), {
        title: pdf.title, kind: 'pdf', scope: '', responsibility: '', detail: '', documents: [],
        source: [pdf.publisher, pdf.pdfUrl], alternate: [pdf.publisher, pdf.sourceUrl],
    }];
}
type FixtureJob = {
    value: Job;
    polls: number;
    effect: 'ingest' | 'review' | 'refresh';
    claimId?: string;
    accept?: boolean;
    uploadId?: string;
};
type Upload = {
    id: string;
    token: string;
    subject: VersionedSubject;
    documentId: string;
    versionId: string;
    filename: string;
    bytes?: Uint8Array;
    size: number;
    finalised: boolean;
    expires: number;
    actionId: string | null;
};
type State = {
    session: Session;
    deal: DealDetail;
    deliveryDeal: DealDetail;
    knowledge: Knowledge;
    claims: Claim[];
    connections: Connection[];
    members: Member[];
    jobs: Map<string, FixtureJob>;
    uploads: Map<string, Upload>;
    receipts: Map<string, {
        body: string;
        status: number;
        payload: unknown;
    }>;
    expires: number;
    signedOut: boolean;
    versions:Map<string,DocumentSummary["latest_version"]>;
    downloads:Map<string,{versionId:string;expires:number}>;
    claimUploads:Map<string,string>;
    savedComplianceReferences: string[];
    complianceDocumentLinks: Map<string, string[]>;
    schedule: ScheduleFixtureState;
    onboarding: FixtureOnboardingView;
};

type CoreResponsibility = 'bd' | 'engineering' | 'qa' | 'compliance';
type FixtureSchemas = components['schemas'];
type AdditionalResponsibility = FixtureSchemas['AdditionalResponsibility'];
type FixtureWorkflowSettings = FixtureSchemas['WorkflowSettings'];
type FixtureOnboardingView = FixtureSchemas['OnboardingView'];
const DELIVERY_TWIN_ID = '10000000-0000-4000-8000-000000000002';
const globalState = globalThis as typeof globalThis & {
    ldtFixtures?: Map<string, State>;
    ldtUploads?: Map<string, {
        state: State;
        upload: Upload;
    }>;
};
const states: Map<string, State> = globalState.ldtFixtures ??= new Map<string, State>();
const uploads: Map<string, {
    state: State;
    upload: Upload;
}> = globalState.ldtUploads ??= new Map<string, {
    state: State;
    upload: Upload;
}>();
const clone = <T,>(value: T): T => structuredClone(value);
const now = () => new Date().toISOString();
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
class FixtureError extends Error {
    constructor(public status: number, public code: string, message: string, public details: Record<string, unknown> = {}) { super(message); }
}
function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}): never { throw new FixtureError(status, code, message, details); }

const workflowOptions: FixtureOnboardingView['workflows'] = [
    { key: 'equipment', label: '完整设备出口', description: '核对整机规格、测试证据和目的地要求' },
    { key: 'spares', label: '零部件与备件出口', description: '核对配件型号、兼容性和买方文件' },
    { key: 'buyer_inspection', label: '买方验收交付', description: '跟踪验收排程和买方、质检确认' },
    { key: 'document_review', label: '文件核验交付', description: '跟踪买方指定文件的核验状态' },
];
const coreResponsibilities: CoreResponsibility[] = ['bd', 'engineering', 'qa', 'compliance'];
function fixtureOnboarding(userId: string): FixtureOnboardingView {
    return {
        files: [], workflows: clone(workflowOptions), enabled: ['equipment', 'buyer_inspection'],
        default_workflow: 'buyer_inspection', published: true,
        settings: {
            owners: { bd: userId, engineering: userId, qa: userId, compliance: userId },
            escalation_hours: 24, require_adverse_news: false,
            owner_labels: { bd: '外贸', engineering: '工程', qa: '质检', compliance: '合规' },
            member_descriptions: { [userId]: '本地样例工作区负责人；未连接真实飞书成员目录。' },
            additional_responsibilities: [],
        },
    };
}
function validUuid(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}
function rejectUnknown(value: Record<string, unknown>, allowed: readonly string[], label: string) {
    const allowedKeys = new Set(allowed);
    if (Object.keys(value).some(key => !allowedKeys.has(key))) fail(422, 'validation_error', `${label}包含不支持的字段。`);
}
function validateWorkflowSettings(state: State, raw: unknown): FixtureWorkflowSettings {
    if (!isRecord(raw)) fail(422, 'validation_error', '流程设置必须是 JSON 对象。');
    rejectUnknown(raw, ['owners', 'owner_labels', 'member_descriptions', 'additional_responsibilities', 'escalation_hours', 'require_adverse_news'], '流程设置');
    const owners = raw.owners === undefined ? {} : raw.owners;
    if (!isRecord(owners)) fail(422, 'validation_error', '负责人设置格式不正确。');
    const memberIds = new Set(state.members.filter(member => member.status === 'active').map(member => member.user_id));
    for (const [key, value] of Object.entries(owners)) {
        if (!coreResponsibilities.includes(key as CoreResponsibility) || !validUuid(value) || !memberIds.has(value))
            fail(422, 'invalid_workflow_owner', '请选择本工作区成员。');
    }
    const escalationHours = raw.escalation_hours === undefined ? 24 : raw.escalation_hours as number;
    if (!Number.isInteger(escalationHours) || escalationHours < 1 || escalationHours > 168)
        fail(422, 'validation_error', '核验升级时限应在 1 到 168 小时之间。');
    const requireAdverseNews = raw.require_adverse_news === undefined ? false : raw.require_adverse_news;
    if (typeof requireAdverseNews !== 'boolean') fail(422, 'validation_error', '负面新闻设置格式不正确。');

    const labels: Partial<Record<CoreResponsibility, string>> = {};
    if (raw.owner_labels !== undefined) {
        if (!isRecord(raw.owner_labels)) fail(422, 'validation_error', '负责人标签格式不正确。');
        if (Object.keys(raw.owner_labels).length > 4) fail(422, 'validation_error', '负责人标签格式不正确。');
        for (const [key, value] of Object.entries(raw.owner_labels)) {
            if (!coreResponsibilities.includes(key as CoreResponsibility) || typeof value !== 'string' || !value.trim() || value.trim().length > 100)
                fail(422, 'validation_error', '负责人标签格式不正确。');
            labels[key as CoreResponsibility] = value.trim();
        }
    }

    const descriptions: Record<string, string> = {};
    if (raw.member_descriptions !== undefined) {
        if (!isRecord(raw.member_descriptions)) fail(422, 'validation_error', '成员说明格式不正确。');
        if (Object.keys(raw.member_descriptions).length > 100) fail(422, 'validation_error', '成员说明格式不正确。');
        for (const [memberId, description] of Object.entries(raw.member_descriptions)) {
            if (!validUuid(memberId) || !memberIds.has(memberId) || typeof description !== 'string' || !description.trim() || description.trim().length > 255)
                fail(422, 'invalid_workflow_member', '成员说明必须对应本工作区中启用的成员。');
            descriptions[memberId] = description.trim();
        }
    }

    const responsibilities: AdditionalResponsibility[] = [];
    const reserved = new Set(coreResponsibilities.map(key => key.toLocaleLowerCase()));
    const seen = new Set<string>();
    if (raw.additional_responsibilities !== undefined) {
        if (!Array.isArray(raw.additional_responsibilities) || raw.additional_responsibilities.length > 20)
            fail(422, 'validation_error', '自定义职责格式不正确。');
        for (const item of raw.additional_responsibilities) {
            if (!isRecord(item)) fail(422, 'validation_error', '自定义职责格式不正确。');
            rejectUnknown(item, ['key', 'label', 'description', 'owner_id'], '自定义职责');
            const responsibilityKey = typeof item.key === 'string' ? item.key.trim() : '';
            const normalizedKey = responsibilityKey.toLocaleLowerCase();
            if (item.owner_id !== null && item.owner_id !== undefined && (!validUuid(item.owner_id) || !memberIds.has(item.owner_id)))
                fail(422, 'invalid_workflow_member', '请选择本工作区中启用的成员。');
            if (!responsibilityKey || responsibilityKey.length > 80
                || reserved.has(normalizedKey) || seen.has(normalizedKey) || typeof item.label !== 'string'
                || !item.label.trim() || item.label.trim().length > 100 || typeof item.description !== 'string'
                || !item.description.trim() || item.description.trim().length > 255)
                fail(422, 'validation_error', '自定义职责格式不正确。');
            seen.add(normalizedKey);
            responsibilities.push({ key: responsibilityKey, label: item.label.trim(), description: item.description.trim(), owner_id: item.owner_id === undefined ? null : item.owner_id as string | null });
        }
    }
    return {
        owners: clone(owners) as Partial<Record<CoreResponsibility, string>>,
        escalation_hours: escalationHours as number,
        require_adverse_news: requireAdverseNews,
        ...(raw.owner_labels === undefined ? {} : { owner_labels: labels }),
        ...(raw.member_descriptions === undefined ? {} : { member_descriptions: descriptions }),
        ...(raw.additional_responsibilities === undefined ? {} : { additional_responsibilities: responsibilities }),
    };
}
function validClaimValue(input:unknown):input is ClaimValue {
    if(!input||typeof input!=='object')return false;
    const {kind,value}=input as {kind:string;value:Record<string,unknown>};
    if(!value||typeof value!=='object')return false;
    const fields:Record<string,string[]>={legal_identifier:['scheme','identifier'],product_spec:['attribute','value'],test_result:['report_reference','product_model','attribute','value','unit','conditions'],certification:['certificate_reference','scheme','issuer'],delivery_reference:['reference_id','product_id','unit']};
    if(!fields[kind]||!fields[kind].every(key=>typeof value[key]==='string'))return false;
    if(kind==='certification'&&(!Array.isArray(value.product_models)||!value.product_models.every(x=>typeof x==='string')))return false;
    if(kind==='delivery_reference'&&(!Number.isInteger(value.quantity)||Number(value.quantity)<=0))return false;
    return true;
}
const companyEvidence: Evidence = {
    ...clone(e203), id: '00000000-0000-4000-8000-000000000205',
    quote: 'SYNTHETIC COMPANY NOTE: Müller Industrial GmbH supplied illustrative reference DEMO-DE-001. This is not a registry verification.',
    summary: '本地公司资料样例，登记信息尚未向官方来源核实。',
    translation_zh: '公司资料样例：Müller Industrial GmbH 提供的示例编号为 DEMO-DE-001，此处不代表官方登记核验。',
    document_version_id: null, locator: '公司资料样例',
    provenance: { ...e203.provenance, source_snapshot_id: '00000000-0000-4000-8000-000000000026', external_id: 'local-company-note', provenance: 'synthetic' },
};
const complianceReference = complianceBaseline.entries['DE:machinery'][0];
const complianceEvidence: Evidence = {
    ...clone(e203),
    id: '00000000-0000-4000-8000-000000000206',
    quote: complianceReference.detail,
    summary: complianceReference.title,
    translation_zh: null,
    source_url: complianceReference.source[1],
    page_index: null,
    box: null,
    locator: 'public_reference',
    document_version_id: null,
    highlight_verified: false,
    provenance: { ...e203.provenance,
        source_snapshot_id: '00000000-0000-4000-8000-000000000027',
        source_system: 'compliance_reference', external_id: 'de-machinery-reference',
        source_url: complianceReference.source[1], provenance: 'provided',
    },
};
function externalCompanies(state: State): CompanySummary[] {
    return [
        { id: state.deal.parties[1].company_id, legal_name: state.deal.parties[1].company_name, jurisdiction: 'DE', description: '德国工业设备采购方。当前正在评估 P100 工业泵供货合作。', knowledge_revision: 1 },
        { id: '00000000-0000-4000-8000-000000000014', legal_name: 'Nordic Flow Partners', jurisdiction: 'SE', description: '北欧工业设备渠道商，尚未建立具体商机。', knowledge_revision: 1 },
    ];
}
function companySummary(state: State, id: string): CompanySummary | undefined {
    return state.knowledge.manufacturer?.id === id ? state.knowledge.manufacturer : externalCompanies(state).find(c => c.id === id);
}
function companyDeals(state: State, companyId: string) {
    return [state.deal, state.deliveryDeal]
        .filter(deal => deal.parties.some(party => party.company_id === companyId))
        .map(deal => ({ id: deal.id, title: deal.title }));
}
function requireSubject(state: State, type: string | null, id: string | null) {
    const exists = type === 'company' ? id && companySummary(state, id) : type === 'product' ? state.knowledge.products.find(p => p.id === id) : type === 'deal' && (state.deal.id === id || state.deliveryDeal.id === id);
    if (!exists) fail(404, 'not_found', '资料对象不存在。');
}
function seedCompanyKnowledge(state: State) {
    const claimId = '00000000-0000-4000-8000-000000000810';
    if (!state.claims.some(c => c.id === claimId)) state.claims.push({
        id: claimId, subject: { type: 'company', id: state.deal.parties[1].company_id },
        kind: 'legal_identifier', value: { scheme: '示例登记编号', identifier: 'DEMO-DE-001', jurisdiction: 'DE' },
        status: 'accepted', evidence_ids: [companyEvidence.id], supersedes_id: null,
        created_at: '2026-11-18T08:00:00Z', reviewed_at: '2026-11-18T08:00:00Z',
    });
}
function paginate<T>(url: URL, items: T[]) {
    const limit = Number(url.searchParams.get('limit') ?? 20);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail(422, 'validation_error', '分页数量应在 1 到 100 之间。');
    const filters = [...url.searchParams].filter(([key]) => key !== 'cursor').sort(([a], [b]) => a.localeCompare(b));
    const signature = url.pathname + JSON.stringify(filters);
    let offset = 0;
    const cursor = url.searchParams.get('cursor');
    if (cursor) {
        try {
            const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString());
            if (parsed.signature !== signature || !Number.isInteger(parsed.offset) || parsed.offset < 0 || parsed.offset >= items.length) throw new Error();
            offset = parsed.offset;
        } catch { fail(400, 'invalid_cursor', '分页已失效，请重新加载。'); }
    }
    const end = offset + limit;
    return { items: items.slice(offset, end), total: items.length, next_cursor: end < items.length ? Buffer.from(JSON.stringify({ signature, offset: end })).toString('base64url') : null };
}
function dealEvidence(state: State, evidenceId: string): Evidence {
    const linked = state.deal.findings.some(f => (f.evidence_ids ?? []).includes(evidenceId))
        || state.deal.actions.some(a => a.completion_evidence_id === evidenceId)
        || state.claims.some(c => c.subject.type === 'deal' && c.subject.id === state.deal.id && c.evidence_ids.includes(evidenceId));
    const evidence = [e200, e201, e202, e203, e204, companyEvidence, complianceEvidence].find(e => e.id === evidenceId);
    if (!linked || !evidence) fail(404, 'not_found', '此商机没有关联该证据。');
    const upload = evidenceId === e204.id ? [...state.uploads.values()].find(u => u.finalised) : undefined;
    return clone(upload ? { ...evidence, document_version_id: upload.versionId } : evidence) as Evidence;
}
function sharedEvidence(state: State, evidenceId: string, subjectType: string | null, subjectId: string | null): Evidence {
    if (!['company', 'product'].includes(subjectType ?? '') || !subjectId) fail(422, 'validation_error', '请选择公司或产品资料。');
    requireSubject(state, subjectType, subjectId);
    const evidence = [e200, e201, e202, e203, e204, companyEvidence].find(e => e.id === evidenceId);
    const claimLinked = state.claims.some(c => c.subject.type === subjectType && c.subject.id === subjectId && c.evidence_ids.includes(evidenceId));
    const documentLinked = evidence && state.deal.documents.some(d => d.subject.type === subjectType && d.subject.id === subjectId && d.latest_version.id === evidence.document_version_id);
    if (!evidence || (!claimLinked && !documentLinked)) fail(404, 'not_found', '该资料对象没有此来源。');
    const upload = evidence.id === e204.id ? [...state.uploads.values()].find(u => u.finalised && u.subject.type === subjectType && u.subject.id === subjectId) : undefined;
    return clone(upload ? { ...evidence, document_version_id: upload.versionId } : evidence) as Evidence;
}
function deliveryTwin(primary: DealDetail): DealDetail {
    const deal = clone(primary);
    deal.id = DELIVERY_TWIN_ID;
    deal.title = 'P100 工业泵 · 德国交付订单';
    deal.status = 'active';
    deal.commercial_stage = 'won';
    deal.revision = 1;
    deal.updated_at = now();
    deal.opportunity = deal.opportunity ? { ...deal.opportunity, title: '德国工业泵交付订单' } : null;
    deal.findings = [];
    deal.requirements = [];
    deal.actions = [];
    deal.documents = [];
    deal.activity = [];
    deal.activity_next_cursor = null;
    deal.active_jobs = [];
    deal.allowed_commands = ['edit'];
    deal.source_check_status = 'complete';
    deal.source_checked_at = now();
    deal.recommendation = { state: 'ready_for_next_step', summary: '订单已确认，可继续安排买方验收与发运。', main_blocker: '' };
    deal.provenance = deal.provenance.map(source => ({ ...source, provenance: 'synthetic' }));
    return deal;
}
function initial(): State {
    const deal = { ...clone(changed), delivery_completed: false } as DealDetail;
    deal.title = 'P100 工业泵 · 德国供货合作';
    deal.manufacturer.legal_name = '华源流体设备';
    deal.manufacturer.description = '工业流体设备制造商 · 产品资料由团队共享';
    deal.parties[0].company_name = deal.manufacturer.legal_name;
    deal.parties[1].company_name = 'Müller Industrial GmbH';
    deal.opportunity!.buyer_label = deal.parties[1].company_name;
    deal.opportunity!.title = '德国工业泵供货询盘';
    deal.product!.name = 'P100 工业离心泵';
    const reqLabels = ['流量达到 100 m³/h', '提供英文安装手册', '提供 P100 型号专项测试报告'];
    deal.requirements.forEach((r, i) => r.label = reqLabels[i] ?? r.label);
    const explanations = ['现有产品规格书支持该流量要求，额定流量为 110 m³/h。', '已关联 P100 型号的英文安装手册。', '尚未连接实时筛查来源，交易方风险仍需核实。', '买方新增了型号专项测试要求，现有规格书无法替代测试报告。'];
    deal.findings.forEach((f, i) => f.explanation = explanations[i] ?? f.explanation);
    deal.actions.forEach(a => a.title = a.resolution_mode === 'evidence' ? '补充 P100 型号测试报告' : '核实交易方身份与筛查信息');
    deal.recommendation = { state: 'clarify_and_prepare', summary: '产品流量与英文手册已有证据支持。补齐型号测试报告，并继续核实交易方信息。', main_blocker: 'P100 型号专项测试证据缺失' };
    deal.documents.forEach((d, i) => d.title = i === 0 ? 'P100 产品规格书' : 'P100 英文安装手册');
    deal.activity.forEach((a, i) => { a.summary = i === 0 ? '买方新增型号专项测试要求；现有流量与手册判定保持不变。' : '已接收询盘并关联公司现有产品资料。'; a.actor_display_name = '商机助手'; });
    deal.findings.push({ ...clone(deal.findings[0]),
        id: '70000000-0000-4000-8000-000000000099',
        check_key: 'market_product_compliance', kind: 'requirement', requirement_id: null,
        status: 'unresolved',
        explanation: '核对所供设备的市场准入要求，并补齐适用的符合性资料。',
        evidence_ids: [complianceEvidence.id],
    });
    const deliveryDeal = deliveryTwin(deal);
    const session: Session = { user: { id: crypto.randomUUID(), display_name: '林岚' }, workspace: { id: crypto.randomUUID(), name: '华源流体 · 海外业务', primary_company_id: deal.manufacturer.id }, role: 'owner', mode: 'team', capabilities: ['deal_write', 'evidence_upload', 'fact_review', 'refresh', 'connections_manage', 'members_manage'], csrf_token: crypto.randomUUID(), expires_at: new Date(Date.now() + 8 * 3600000).toISOString() };
    const know = clone(knowledge) as Knowledge;
    know.manufacturer = clone(deal.manufacturer);
    know.products = [clone(deal.product!)];
    const claims: Claim[] = [{ id: crypto.randomUUID(), subject: { type: 'product', id: deal.product!.id }, kind: 'product_spec', value: { attribute: '额定流量', value: '110', unit: 'm³/h' }, status: 'accepted', evidence_ids: [e200.id], supersedes_id: null, created_at: now(), reviewed_at: now() }];
    return { session, deal, deliveryDeal, savedComplianceReferences: [], complianceDocumentLinks: new Map(), knowledge: know, claims, connections: [{ id: '00000000-0000-4000-8000-000000000900', provider: 'feishu', tenant_name: '华源流体', status: 'needs_setup', revision: 1, last_success_at: null, error_code: null, resources: [{ id: crypto.randomUUID(), resource_type: 'chat', external_id: 'oc_local_export_team', title: '海外业务协作群', enabled: true, access_status: 'unknown' }, { id: crypto.randomUUID(), resource_type: 'document', external_id: 'doc_local_p100', title: 'P100 产品与交付资料', enabled: true, access_status: 'unknown' }] }], members: [{ id: crypto.randomUUID(), user_id: session.user.id, display_name: session.user.display_name, feishu_open_id: 'ou_local_owner', role: 'owner', status: 'active', revision: 1 }], jobs: new Map(), uploads: new Map(), receipts: new Map(), expires: Date.now() + 8 * 3600000, signedOut: false,versions:new Map(deal.documents.map(d=>[d.latest_version.id,clone(d.latest_version)])),downloads:new Map(),claimUploads:new Map(), schedule: createScheduleFixture(session.user.id), onboarding: fixtureOnboarding(session.user.id) };
}
function result(data: unknown, status = 200, cookie?: string): Response { const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Data-Source': 'fixtures' }; if (cookie)
    headers['Set-Cookie'] = cookie; return status === 204 ? new Response(null, { status, headers }) : Response.json(data, { status, headers }); }
function cookieId(request: Request) { return request.headers.get('cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith('ldt_local_fixture='))?.split('=')[1]; }
function revision(actual: number, supplied: unknown) { if (actual !== supplied)
    fail(409, 'stale_revision', '资料已更新，请刷新后再操作。', { current_revision: actual }); }
function version(state: State, subject: VersionedSubject) {
    if (!subject || !['company', 'product', 'deal'].includes(subject.type))
        fail(422, 'validation_error', '请选择资料所属对象。');
    if (subject.type === 'deal') {
        if (subject.id !== state.deal.id)
            fail(404, 'not_found', '商机不存在。');
        revision(state.deal.revision, subject.base_revision);
    }
    else {
        const item = subject.type === 'company' ? state.knowledge.manufacturer : state.knowledge.products.find(p => p.id === subject.id);
        if (!item || item.id !== subject.id)
            fail(404, 'not_found', '资料对象不存在。');
        revision(item.knowledge_revision, subject.base_knowledge_revision);
    }
}
function requireDeal(state: State, id: string) { if (id !== state.deal.id)
    fail(404, 'not_found', '商机不存在。'); }
function requireDeliveryDeal(state: State, id: string) { if (id !== state.deliveryDeal.id)
    fail(404, 'not_found', '交付商机不存在。'); }
function fixtureSlots(raw: unknown, field: string): FixtureSchemas['TestSlot'][] {
    if (!Array.isArray(raw) || raw.length > 8) fail(422, 'validation_error', `${field}格式不正确。`);
    const slots = raw.map((value) => {
        if (isRecord(value)) rejectUnknown(value, ['label', 'start', 'end'], field);
        if (!isRecord(value) || typeof value.label !== 'string' || !value.label.trim() || value.label.trim().length > 100
            || typeof value.start !== 'string' || typeof value.end !== 'string')
            fail(422, 'validation_error', `${field}格式不正确。`);
        const start = Date.parse(value.start), end = Date.parse(value.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
            fail(422, 'validation_error', '验收时段的结束时间必须晚于开始时间。');
        return { label: value.label.trim(), start: value.start, end: value.end };
    });
    const ordered = orderedSlots(slots);
    if (ordered.some((value, index) => index > 0 && Date.parse(ordered[index - 1].end) > Date.parse(value.start)))
        fail(422, 'validation_error', '共享验收台的时段不能重叠。');
    return ordered;
}
function fixtureInputs(raw: unknown): FixtureSchemas['DeliveryInputs'] {
    if (!isRecord(raw)) fail(422, 'validation_error', '交付条件格式不正确。');
    rejectUnknown(raw, ['ready_at', 'due_at', 'test_minutes', 'release_minutes', 'freight', 'buyer_timezone'], '交付条件');
    const readyAt = raw.ready_at, dueAt = raw.due_at;
    if (typeof readyAt !== 'string' || typeof dueAt !== 'string' || !Number.isFinite(Date.parse(readyAt)) || !Number.isFinite(Date.parse(dueAt)))
        fail(422, 'validation_error', '请填写有效的准备和到货时间。');
    const testMinutes = raw.test_minutes, releaseMinutes = raw.release_minutes === undefined ? 0 : raw.release_minutes;
    if (typeof testMinutes !== 'number' || typeof releaseMinutes !== 'number'
        || !Number.isInteger(testMinutes) || testMinutes < 1 || testMinutes > 1440 || !Number.isInteger(releaseMinutes) || releaseMinutes < 0 || releaseMinutes > 10080)
        fail(422, 'validation_error', '验收和放行时长格式不正确。');
    if (!Array.isArray(raw.freight) || raw.freight.length < 1 || raw.freight.length > 4)
        fail(422, 'validation_error', '请至少填写一条运输方案。');
    const freight = raw.freight.map((value) => {
        if (isRecord(value)) rejectUnknown(value, ['label', 'cutoff', 'departure', 'arrival', 'cost'], '运输方案');
        if (!isRecord(value) || typeof value.label !== 'string' || !value.label.trim() || value.label.trim().length > 100
            || typeof value.cutoff !== 'string' || typeof value.departure !== 'string' || typeof value.arrival !== 'string')
            fail(422, 'validation_error', '运输方案格式不正确。');
        const cutoff = Date.parse(value.cutoff), departure = Date.parse(value.departure), arrival = Date.parse(value.arrival);
        const cost = (value.cost ?? 0) as number;
        if (![cutoff, departure, arrival].every(Number.isFinite) || !(cutoff <= departure && departure < arrival)
            || (value.cost !== undefined && (typeof value.cost !== 'number' || !Number.isInteger(cost))) || cost < 0 || cost > 10_000_000)
            fail(422, 'validation_error', '运输时间须依次为截货、发运、到货。');
        return { label: value.label.trim(), cutoff: value.cutoff, departure: value.departure, arrival: value.arrival, cost };
    });
    if (raw.buyer_timezone !== undefined && raw.buyer_timezone !== null && typeof raw.buyer_timezone !== 'string')
        fail(422, 'validation_error', '买方时区格式不正确。');
    if (typeof raw.buyer_timezone === 'string') {
        try { new Intl.DateTimeFormat('en-US', { timeZone: raw.buyer_timezone }).format(); }
        catch { fail(422, 'validation_error', '买方时区格式不正确。'); }
    }
    return { ready_at: readyAt, due_at: dueAt, test_minutes: testMinutes, release_minutes: releaseMinutes, freight, buyer_timezone: raw.buyer_timezone === undefined ? null : raw.buyer_timezone as string | null };
}
function recoveryDecision(raw: Record<string, unknown>): FixtureSchemas['RecoveryDecision'] {
    rejectUnknown(raw, ['base_revision', 'decision', 'current_start', 'new_start'], '恢复决定');
    const decisions: FixtureSchemas['RecoveryDecision']['decision'][] = ['buyer', 'qa', 'qa_time', 'qa_video', 'decline_qa_time', 'decline_qa_video', 'reschedule', 'restore_onsite', 'keep_schedule', 'decline_video', 'reopen_video'];
    if (!Number.isInteger(raw.base_revision) || Number(raw.base_revision) < 1 || typeof raw.current_start !== 'string'
        || !Number.isFinite(Date.parse(raw.current_start)) || !decisions.includes(raw.decision as FixtureSchemas['RecoveryDecision']['decision'])
        || (raw.new_start !== undefined && raw.new_start !== null && (typeof raw.new_start !== 'string' || !Number.isFinite(Date.parse(raw.new_start)))))
        fail(422, 'validation_error', '恢复决定格式不正确。');
    return { base_revision: raw.base_revision as number, current_start: raw.current_start, decision: raw.decision as FixtureSchemas['RecoveryDecision']['decision'], new_start: raw.new_start === undefined ? null : raw.new_start as string | null };
}
function event(state: State, summary: string, findings: string[] = [], actions: string[] = []) {
    state.deal.revision++;
    state.deal.updated_at = now();
    const entry: Activity = { id: crypto.randomUUID(), revision: state.deal.revision, sequence: 1, kind: 'case.updated', actor_id: state.session.user.id, occurred_at: now(), payload: { provenance: 'synthetic' }, actor_kind: 'human', actor_display_name: state.session.user.display_name, summary, changed_finding_ids: findings, changed_action_ids: actions };
    state.deal.activity.unshift(entry);
}
function deliveryEvent(state: State, summary: string) {
    state.deliveryDeal.revision++;
    state.deliveryDeal.updated_at = now();
    const entry: Activity = { id: crypto.randomUUID(), revision: state.deliveryDeal.revision, sequence: 1, kind: 'case.updated', actor_id: state.session.user.id, occurred_at: now(), payload: { provenance: 'synthetic' }, actor_kind: 'human', actor_display_name: state.session.user.display_name, summary, changed_finding_ids: [], changed_action_ids: [] };
    state.deliveryDeal.activity.unshift(entry);
}
function primaryDeliveryView(state: State): FixtureSchemas['DeliveryCase'] {
    return {
        revision: state.deal.revision,
        phase: 'review',
        blockers: state.deal.actions.filter(action => action.state === 'open').map(action => action.title),
        screening_hold: state.deal.findings.some(finding => finding.check_key === 'adverse_news' && finding.status === 'unresolved'),
        record: {
            quote: null,
            approved_findings: [],
            quote_history: [],
            accepted_risks: [],
            order: null,
            rejected: null,
            inputs: null,
            disruption: null,
            reschedules: [],
            onsite_restorations: [],
            latest_update: null,
        },
        packet: null,
        exceptions: [],
        waivable_risk: null,
        trade_reviews: [],
        trade_reviewer_id: null,
        qa_owner: null,
    };
}
function fixtureListState(state: State, deal: DealDetail) {
    const terminal = deal.delivery_completed || deal.status !== 'active' || deal.commercial_stage === 'lost';
    const ongoing = deal.commercial_stage === 'won' && !terminal;
    const view = ongoing ? deliveryView(state.schedule, deal.revision) : primaryDeliveryView(state);
    const order = ongoing ? scheduleView(state.schedule, deal.id, deal.title, deal.revision).orders[0] : undefined;
    const review = deal.active_jobs.some(job => job.status === 'needs_review');
    const unresolved = deal.findings.find(finding => finding.is_current
        && ['unresolved', 'not_met', 'stale'].includes(finding.status)
        && finding.kind !== 'context' && finding.check_key !== 'market_research_context');
    const pending = review || deal.actions.some(action => action.state === 'open'
        && ['provide_reference', 'provide_performance_report'].includes(action.action_type)) || Boolean(unresolved)
        || deal.requirements.some(requirement => requirement.review_status === 'proposed');
    const deliveryIssue = ongoing && (!order?.assignment || Boolean(order.infeasible_slot)
        || order.assignment.lateness_seconds > 0
        || ['remote_pending', 'remote_declined'].includes(order.assignment.mode)
        || Boolean(order.record.disruption && Object.keys(order.record.disruption.qa_blocked ?? {}).length));
    const stage: FixtureSchemas['DealListStage'] = deal.delivery_completed ? 'delivered'
        : terminal ? 'closed' : ongoing ? 'fulfillment'
        : view.phase === 'awaiting_buyer' ? 'buyer_confirmation'
        : pending ? 'verification' : 'quote_approval';
    return {
        destination_market: deal.opportunity?.market ?? null,
        list_stage: stage,
        needs_attention: !terminal && (ongoing ? Boolean(deliveryIssue || review) : pending),
        attention_context: review ? 'evidence' as const : ongoing ? 'commercial' as const
            : unresolved?.requirement_id ? 'requirements' as const : 'commercial' as const,
        attention_finding: !ongoing && !review ? unresolved?.check_key ?? null : null,
    };
}
function job(state: State, effect: FixtureJob['effect'], target: {
    type: 'company' | 'product' | 'deal' | 'intake';
    id: string;
} = { type: 'deal', id: state.deal.id }, claimId?: string, accept?: boolean) {
    const id = crypto.randomUUID();
    const value: Job = { id, kind: effect === 'ingest' ? 'evidence_ingestion' : effect === 'review' ? 'evidence_review' : 'reassessment', status: 'queued', target, deal_id: target.type==='deal'?state.deal.id:null, result_revision: null, result_knowledge_revision: null, affected_deal_ids: [], review_claim_ids: [], review_requirement_ids: [], error: null, error_code: null };
    state.jobs.set(id, { value, polls: 0, effect, claimId, accept });
    state.deal.active_jobs.push({ id, kind: value.kind, status: value.status });
    return { job_id: id, target, job_url: '/api/v1/jobs/' + id };
}
function complete(state: State, entry: FixtureJob) {
    if (entry.effect === 'ingest') {
        const candidate = clone(proposed.items[0]) as Claim;
        candidate.id=crypto.randomUUID();
        if(entry.uploadId)state.claimUploads.set(candidate.id,entry.uploadId);
        candidate.subject = { type: entry.value.target.type === 'intake' ? 'deal' : entry.value.target.type, id: entry.value.target.id };
        candidate.status = 'proposed';
        candidate.created_at = now();
        candidate.reviewed_at = null;
        if (!state.claims.some(c => c.id === candidate.id))
            state.claims.push(candidate);
        entry.value.status = 'needs_review';
        entry.value.review_claim_ids = [candidate.id];
    }
    else if (entry.effect === 'review') {
        const claim = state.claims.find(c => c.id === entry.claimId);
        if (!claim)
            fail(404, 'not_found', '待复核事实不存在。');
        claim.status = entry.accept ? 'accepted' : 'rejected';
        claim.reviewed_at = now();
        if (claim.supersedes_id && entry.accept) {
            const prior = state.claims.find(c => c.id === claim.supersedes_id);
            if (prior)
                prior.status = 'superseded';
        }
        let changedIds: string[] = [];
        const changedActions: string[] = [];
        if (claim.kind === 'test_result' && entry.accept && JSON.stringify(claim.value) === JSON.stringify(proposed.items[0].value)) {
            const priorFinding=state.deal.findings.find(f=>f.check_key==='p100_model_test_report');
            const resolved = (clone(updated.findings) as DealDetail['findings']).find(f => f.check_key === 'p100_model_test_report')!;
            resolved.id=crypto.randomUUID();
            resolved.explanation = '已接受的 P100 型号测试样例支持该项要求。交易方筛查状态保持待确认。';
            resolved.created_revision = state.deal.revision + 1;
            resolved.evaluated_at = now();
            state.deal.findings = state.deal.findings.map(f => f.check_key === resolved.check_key ? resolved : f);
            changedIds = [resolved.id];
            state.deal.actions = state.deal.actions.map(a => { if (a.resolution_mode !== 'evidence'||a.finding_id!==priorFinding?.id||a.state!=='open')
                return a; changedActions.push(a.id); return { ...a, state: 'completed', finding_id: resolved.id, completed_at: now(), completion_evidence_id: e204.id, allowed_commands: [] }; });
            state.deal.recommendation = { state: 'clarify_and_prepare', summary: '型号测试证据缺口已解决。交易方身份与筛查信息仍需核实，其他判定保持不变。', main_blocker: '交易方身份与筛查尚未完成' };
        }
        const uploadId=state.claimUploads.get(claim.id);
        const upload=uploadId?state.uploads.get(uploadId):undefined;
        const document=state.deal.documents.find(d=>d.id===upload?.documentId);
        if(document)document.latest_version.parse_state='ready';
        if (claim.subject.type !== 'deal') {
            const subject = claim.subject.type === 'product' ? state.knowledge.products.find(p => p.id === claim.subject.id) : state.knowledge.manufacturer;
            if (subject)
                subject.knowledge_revision++;
        }
        event(state, entry.accept ? '已接受证据并更新关联判定。' : '已拒绝候选事实，原有判定保持不变。', changedIds, changedActions);
        for (const j of state.jobs.values())
            if (j.effect === 'ingest' && j.value.status === 'needs_review'&&j.value.review_claim_ids.includes(claim.id)) {
                j.value.status = 'succeeded';
                state.deal.active_jobs = state.deal.active_jobs.filter(x => x.id !== j.value.id);
            }
        entry.value.status = 'succeeded';
    }
    else {
        event(state, '已完成重新评估；未获得新的交易方筛查证据，未确认事项保持不变。');
        entry.value.status = 'succeeded';
    }
    if (entry.value.status === 'succeeded') {
        if(entry.value.target.type==='deal')entry.value.result_revision=state.deal.revision;
        else entry.value.result_knowledge_revision=(entry.value.target.type==='product'?state.knowledge.products.find(p=>p.id===entry.value.target.id):state.knowledge.manufacturer)?.knowledge_revision??null;
        entry.value.affected_deal_ids = [state.deal.id];
        state.deal.active_jobs = state.deal.active_jobs.filter(x => x.id !== entry.value.id);
    }
    else
        state.deal.active_jobs = state.deal.active_jobs.map(x => x.id === entry.value.id ? { ...x, status: entry.value.status } : x);
}
function simplePdf(): Uint8Array { const stream = 'BT /F1 14 Tf 40 750 Td (LOCAL FIXTURE - P100 test report) Tj 0 -24 Td (Model P100. Measured flow: 108 m3/h.) Tj 0 -24 Td (Synthetic evidence only. No live AI verification.) Tj ET'; const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]; let pdf = '%PDF-1.4\n'; const offsets = [0]; for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
} const start = pdf.length; pdf += `xref\n0 6\n0000000000 65535 f \n` + offsets.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`; return new TextEncoder().encode(pdf); }

function complianceSearchParams(url: URL): ComplianceFixtureParams {
    const scope = url.searchParams.get('scope');
    if (scope === 'all') fail(400, 'invalid_parameter', '合规资料库仅支持团队文档。');
    if (scope !== null && scope !== 'deals') fail(400, 'invalid_parameter', '合规资料库范围不正确。');
    const documentType = url.searchParams.get('document_type') as ComplianceDocumentType | null;
    if (documentType !== null && !['uploaded_pdf', 'external_reference', 'source_excerpt'].includes(documentType))
        fail(422, 'validation_error', '合规资料文档类型不正确。');
    const q = url.searchParams.get('q');
    if (q !== null && q.length > 200) fail(422, 'validation_error', '合规资料搜索词过长。');
    const rawCountry = url.searchParams.get('country');
    if (rawCountry !== null && rawCountry.length > 120) fail(422, 'validation_error', '合规资料国家筛选过长。');
    const industry = url.searchParams.get('industry');
    if (industry !== null && !['machinery', 'electrical', 'textiles', 'unclassified'].includes(industry))
        fail(422, 'validation_error', '合规资料行业筛选不正确。');
    for (const name of ['company_id', 'product_id', 'twin_id']) {
        const value = url.searchParams.get(name);
        if (value !== null && !validUuid(value)) fail(422, 'validation_error', '合规资料对象编号格式不正确。');
    }
    const integer = (name: string, fallback: number) => {
        const raw = url.searchParams.get(name);
        if (raw === null || raw === '') return fallback;
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 1 || (name === 'page_size' && value > 50))
            fail(422, 'validation_error', '合规资料分页参数不正确。');
        return value;
    };
    return {
        q: q || undefined,
        company_id: url.searchParams.get('company_id') || undefined,
        product_id: url.searchParams.get('product_id') || undefined,
        twin_id: url.searchParams.get('twin_id') || undefined,
        country: rawCountry ? normalizeComplianceCountry(rawCountry) ?? undefined : undefined,
        document_type: documentType ?? undefined,
        industry: (industry || undefined) as ComplianceFixtureParams['industry'],
        official: url.searchParams.get('official') === 'true',
        page: integer('page', 1),
        page_size: integer('page_size', 10),
    };
}

function complianceDeals(state: State): ComplianceDealInput[] {
    return [state.deal, state.deliveryDeal] as unknown as ComplianceDealInput[];
}

function complianceFixtureInput(state: State): {
    deals: ComplianceDealInput[];
    baselineEntries: Readonly<Record<string, readonly Entry[]>>;
    resolveEvidence: (evidenceId: string, deal: ComplianceDealInput) => import('./compliance-fixtures').ComplianceEvidenceInput | undefined;
    savedReferenceIds: readonly string[];
    documentLinks: ComplianceDocumentLinks;
} {
    const resolveEvidence = (evidenceId: string, deal: ComplianceDealInput) => {
        if (deal.id !== state.deal.id) return undefined;
        try { return dealEvidence(state, evidenceId); }
        catch { return undefined; }
    };
    return {
        deals: complianceDeals(state),
        baselineEntries: officialEntries,
        resolveEvidence,
        savedReferenceIds: state.savedComplianceReferences,
        documentLinks: state.complianceDocumentLinks,
    };
}

function validateComplianceTwinIds(state: State, raw: unknown): string[] {
    if (!Array.isArray(raw)) fail(422, 'validation_error', '关联 Twin 必须是编号数组。');
    const ids: string[] = [];
    const known = new Set(complianceDeals(state).map(deal => deal.id));
    for (const value of raw) {
        if (!validUuid(value)) fail(422, 'validation_error', '关联 Twin 编号不正确。');
        if (!known.has(value)) fail(404, 'not_found', '关联 Twin 不属于当前工作区。');
        if (!ids.includes(value)) ids.push(value);
    }
    return ids;
}

function complianceReferenceItem(state: State, referenceId: string) {
    const item = complianceReferenceFixture(complianceFixtureInput(state), referenceId);
    if (!item) fail(404, 'not_found', '未找到该合规文档。');
    return item;
}

export async function fixtureResponse(request: Request, path: string[]): Promise<Response> {
    try {
        const url = new URL(request.url), method = request.method, key = path.join('/');
        if (key.startsWith('_fixture/uploads/') && method === 'PUT') {
            const match = uploads.get(path[2]);
            if (!match || url.searchParams.get('token') !== match.upload.token || Date.now() > match.upload.expires)
                fail(410, 'upload_intent_expired', '上传已过期。');
            const bytes = new Uint8Array(await request.arrayBuffer());
            if (bytes.length !== match.upload.size || bytes.length > 6000000)
                fail(422, 'upload_invalid', '文件大小与上传请求不一致。');
            if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-')
                fail(415, 'unsupported_media_type', '请选择有效的 PDF 文件。');
            match.upload.bytes = bytes;
            return result(null, 204);
        }
        let sid = cookieId(request);
        let state = sid ? states.get(sid) : undefined;
        let setCookie: string | undefined;
        if (!state || Date.now() > state.expires) {
            sid = crypto.randomUUID();
            state = initial();
            states.set(sid, state);
            setCookie = `ldt_local_fixture=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`;
            for (const [id, s] of states)
                if (Date.now() > s.expires)
                    states.delete(id);
        }
        if (key === 'auth/local/start' || key === 'auth/password') {
            const passwordEntry = key === 'auth/password';
            if (method !== (passwordEntry ? 'POST' : 'GET')) fail(405, 'method_not_allowed', '请使用登录入口。');
            const credentials = passwordEntry ? await request.json() : null;
            if (passwordEntry && (credentials?.email !== 'browser-test@example.test' || credentials?.password !== 'browser-fixture'))
                fail(401, 'authentication_required', '本地测试登录凭据无效。');
            const returnTo = passwordEntry ? credentials?.return_to ?? '/' : url.searchParams.get('return_to') ?? '/';
            if (typeof returnTo !== 'string') fail(400, 'invalid_return_to', '返回地址无效。');
            const target = new URL(returnTo, 'https://local-fixture.invalid');
            if (!returnTo.startsWith('/') || returnTo.startsWith('//') || /[\\\r\n]/.test(returnTo)
                || target.origin !== 'https://local-fixture.invalid' || target.pathname.startsWith('/api/'))
                fail(400, 'invalid_return_to', '返回地址无效。');
            const origin = request.headers.get('origin');
            const publicHost = request.headers.get('host');
            const publicOrigin = publicHost ? `${url.protocol}//${publicHost}` : url.origin;
            if (request.headers.get('sec-fetch-site') === 'cross-site' ||
                (origin && origin !== url.origin && origin !== publicOrigin))
                fail(403, 'operation_forbidden', '请从本地工作区登录入口继续。');
            const member = state.members.find(m => m.user_id === state.session.user.id);
            if (!member || member.status !== 'active') fail(403, 'membership_required', '当前成员未获授权或已停用。');
            // Explicit fixture-mode re-entry only; never a verified Feishu identity.
            state.signedOut = false;
            state.session.csrf_token = crypto.randomUUID();
            if (passwordEntry) return result({ return_to: target.pathname + target.search + target.hash }, 200, setCookie);
            const headers = new Headers({ Location: target.pathname + target.search + target.hash, 'Cache-Control': 'no-store', 'X-Data-Source': 'fixtures' });
            if (setCookie) headers.set('Set-Cookie', setCookie);
            return new Response(null, { status: 302, headers });
        }
        if(state.signedOut)fail(401,'authentication_required','请通过飞书登录。');
        const member=state.members.find(m=>m.user_id===state.session.user.id);
        if(!member||member.status!=='active')fail(403,'membership_required','当前成员未获授权或已停用。');
        state.session.role=member.role;
        state.session.capabilities=member.role==='owner'?['deal_write','evidence_upload','fact_review','refresh','connections_manage','members_manage']:member.role==='editor'?['deal_write','evidence_upload','fact_review','refresh']:[];
        seedCompanyKnowledge(state);
        if(key==='session'&&method==='GET')return result(state.session,200,setCookie);
        if ((path[0] === 'members' || path[0] === 'connections' && method !== 'GET') && member.role !== 'owner')
            fail(403, 'operation_forbidden', '只有工作区管理员可以执行此操作。');
        if (method !== 'GET' && method !== 'DELETE' && member.role === 'viewer')
            fail(403, 'operation_forbidden', '当前成员没有编辑权限。');
        let body: Record<string, unknown> = {};
        let receiptKey = '';
        let bodyText = '';
        if (method !== 'GET') {
            if (request.headers.get('X-CSRF-Token') !== state.session.csrf_token)
                fail(403, 'operation_forbidden', '会话校验失败，请刷新后重试。');
            if (method !== 'DELETE') {
                bodyText = await request.text();
                try {
                    body = JSON.parse(bodyText);
                    if(!body||typeof body!=='object'||Array.isArray(body))fail(422,'validation_error','请求必须是 JSON 对象。');
                }
                catch {
                    fail(422, 'validation_error', '请求格式不正确。');
                }
                const idem = request.headers.get('Idempotency-Key');
                if (!idem)
                    fail(422, 'validation_error', '缺少请求标识。');
                receiptKey = method + key + idem;
                const receipt = state.receipts.get(receiptKey);
                if (receipt) {
                    if (receipt.body !== bodyText)
                        fail(409, 'idempotency_conflict', '同一请求标识不能用于不同操作。');
                    return result(receipt.payload, receipt.status, setCookie);
                }
            }
        }
        const finish = (payload: unknown, status = 200) => { if (receiptKey)
            state!.receipts.set(receiptKey, { body: bodyText, status, payload: clone(payload) }); return result(payload, status, setCookie); };
        if (path[0] === 'files' && path[1] === 'company' && (path.length === 3 || path.length === 4) && method === 'GET') {
            if (!companySummary(state, path[2])) fail(404, 'not_found', '找不到该公司。');
            return finish({ folders: [], files: [] });
        }
        if (key === 'chat/conversations' && method === 'GET')
            return finish([state.deal, state.deliveryDeal].map((deal, mascot_slot) => ({
                id: deal.id, title: deal.title, deal_id: deal.id, mascot_slot,
                active: deal.status === 'active',
                completed: deal.delivery_completed,
                closed: deal.status !== 'active' || deal.commercial_stage === 'lost' || deal.delivery_completed,
            })));
        if (key === 'compliance/official-pdfs' && method === 'GET')
            return finish({ items: officialPdfs });
        if (key === 'compliance/relationships' && method === 'GET')
            return finish({ items: externalCompanies(state).map(company => ({ company, deals: [state.deal, state.deliveryDeal].filter(deal => deal.status === 'active' && (deal.manufacturer.id === company.id || deal.parties.some(party => party.company_id === company.id))).map(deal => ({ id: deal.id, title: deal.title })) })) });
        if (key === 'compliance/library/search' && method === 'GET') {
            const params = complianceSearchParams(url);
            return finish(searchComplianceFixtures({ ...complianceFixtureInput(state), params }));
        }
        if (key === 'compliance/library/references' && method === 'GET') {
            const params = complianceSearchParams(url);
            return finish(searchComplianceReferences({ ...complianceFixtureInput(state), params }));
        }
        if (key === 'compliance/library/references' && method === 'POST') {
            rejectUnknown(body, ['reference_id', 'twin_ids'], '合规文档');
            if (typeof body.reference_id !== 'string' || !body.reference_id.trim() || body.reference_id.length > 256)
                fail(422, 'validation_error', '请选择有效的合规参考。');
            const item = complianceReferenceItem(state, body.reference_id.trim());
            const suppliedTwinIds = body.twin_ids === undefined ? [] : validateComplianceTwinIds(state, body.twin_ids);
            const alreadyAdded = item.in_workspace;
            if (!alreadyAdded) {
                if (!state.savedComplianceReferences.some(id => id === item.id)) state.savedComplianceReferences.push(item.id);
                state.complianceDocumentLinks.set(item.id, suppliedTwinIds);
            } else if (suppliedTwinIds.length) {
                const mergedTwinIds = [...new Set([...item.twins.map(twin => twin.id), ...suppliedTwinIds])];
                state.complianceDocumentLinks.set(item.id, mergedTwinIds);
            }
            const saved = complianceReferenceItem(state, item.id);
            return finish({ item: { ...saved, in_workspace: true }, already_added: alreadyAdded });
        }
        if (key === 'compliance/library/references/links' && method === 'PUT') {
            rejectUnknown(body, ['reference_id', 'twin_ids'], '合规文档关联');
            if (typeof body.reference_id !== 'string' || !body.reference_id.trim() || body.reference_id.length > 256)
                fail(422, 'validation_error', '请选择有效的合规文档。');
            if (body.twin_ids === undefined) fail(422, 'validation_error', '请提供关联 Twin。');
            const item = complianceReferenceItem(state, body.reference_id.trim());
            if (!item.in_workspace) fail(404, 'not_found', '未找到该团队合规文档。');
            const twinIds = validateComplianceTwinIds(state, body.twin_ids);
            state.complianceDocumentLinks.set(item.id, twinIds);
            return finish({ item: complianceReferenceItem(state, item.id) });
        }
        if (key === 'compliance/library/filters' && method === 'GET') {
            const countryLabels = Object.fromEntries(markets.map(market => [market.code, market.name]));
            const input = complianceFixtureInput(state);
            return finish(complianceFilters(input.deals, countryLabels, {
                baselineEntries: input.baselineEntries,
                resolveEvidence: input.resolveEvidence,
                savedReferenceIds: input.savedReferenceIds,
                documentLinks: input.documentLinks,
            }));
        }
        if (path[0] === 'compliance' && path.length === 3 && method === 'GET')
            return finish({ entries: complianceBaseline.entries[`${path[1]}:${path[2]}`] ?? [], reviewedOn: complianceBaseline.reviewedOn });
        if (key === 'session' && method === 'DELETE') {
            state.signedOut = true;
            return finish(null, 204);
        }
        if (key === 'workspace/onboarding' && method === 'GET') {
            if (member.role !== 'owner') fail(403, 'owner_required', '只有工作区所有者可以设置公司资料。');
            return finish(clone(state.onboarding));
        }
        if (key === 'workspace/onboarding/settings' && method === 'PUT') {
            if (member.role !== 'owner') fail(403, 'owner_required', '只有工作区所有者可以设置流程。');
            state.onboarding.settings = validateWorkflowSettings(state, body);
            return finish(clone(state.onboarding));
        }
        if (key === 'delivery/schedule' && method === 'GET') {
            const schedule = scheduleView(state.schedule, state.deliveryDeal.id, state.deliveryDeal.title, state.deliveryDeal.revision);
            return finish(state.deliveryDeal.status === 'active' ? schedule : { ...schedule, orders: [] });
        }
        if (key === 'delivery/availability-day' && method === 'PUT') {
            rejectUnknown(body, ['day', 'unavailable'], '验收日期设置');
            const { day, unavailable } = body;
            if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof unavailable !== 'boolean')
                fail(422, 'validation_error', '请提供有效的验收日期和状态。');
            const date = new Date(`${day}T00:00:00Z`);
            if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== day)
                fail(422, 'validation_error', '请提供有效的验收日期。');
            const days = new Set(state.schedule.unavailableDays);
            if (unavailable) days.add(day);
            else days.delete(day);
            state.schedule.unavailableDays = [...days].sort();
            const schedule = scheduleView(state.schedule, state.deliveryDeal.id, state.deliveryDeal.title, state.deliveryDeal.revision);
            return finish(state.deliveryDeal.status === 'active' ? schedule : { ...schedule, orders: [] });
        }
        if (path[0] === 'delivery' && path[1] === 'calendar' && method === 'PUT') {
            rejectUnknown(body, ['slots', 'previous_slots'], '共享验收台设置');
            const slots = fixtureSlots(body.slots, 'slots');
            const previousSlots = fixtureSlots(body.previous_slots, 'previous_slots');
            if (!sameSlotList(previousSlots, state.schedule.slots))
                fail(409, 'calendar_changed', '验收时段已更新，请重新打开编辑。');
            const fixed = fixedSlot(state.schedule.record);
            if (fixed && !slots.some(value => value.start === fixed.start && value.end === fixed.end))
                fail(409, 'confirmed_window', '请先为订单确认新的验收时段。');
            state.schedule.slots = slots;
            return finish(scheduleView(state.schedule, state.deliveryDeal.id, state.deliveryDeal.title, state.deliveryDeal.revision));
        }
        if (key === 'deals' && method === 'GET') {
            let items = [state.deal, state.deliveryDeal];
            const country = url.searchParams.get('country');
            if (country !== null) {
                if (!/^[A-Za-z]{2}$/.test(country)) fail(422, 'validation_error', '国家或地区代码不正确。');
                const companies = new Set(externalCompanies(state)
                    .filter(company => company.jurisdiction?.trim().toUpperCase() === country.toUpperCase())
                    .map(company => company.id));
                items = items.filter(deal => deal.parties.some(party => companies.has(party.company_id)));
            }
            const companyId = url.searchParams.get('company_id');
            if (url.searchParams.has('company_id')) {
                if (!companyId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(companyId)) fail(422, 'validation_error', '公司编号格式不正确。');
                requireSubject(state, 'company', companyId); items = items.filter(d => d.manufacturer.id === companyId || d.parties.some(p => p.company_id === companyId)); }
            const q = url.searchParams.get('q')?.toLowerCase();
            if (q)
                items = items.filter(d => (d.title + d.parties.map(p => p.company_name).join('')).toLowerCase().includes(q));
            const status = url.searchParams.get('status');
            if (status) items = items.filter(d => d.status === status);
            const phase = url.searchParams.get('phase');
            if (phase) {
                if (!['pre_sale', 'fulfillment', 'ended'].includes(phase))
                    fail(422, 'validation_error', '无效的商业阶段。');
                items = items.filter(deal => dealPhase(deal) === phase);
            }
            const stage = url.searchParams.get('commercial_stage');
            if (stage)
                items = items.filter(d => d.commercial_stage === stage);
            const destinationCountry = url.searchParams.get('destination_country');
            if (destinationCountry !== null) {
                if (!/^[A-Za-z]{2}$/.test(destinationCountry)) fail(422, 'validation_error', '国家或地区代码不正确。');
                items = items.filter(d => regionCode(d.opportunity?.market) === destinationCountry.toUpperCase());
            }
            const listStage = url.searchParams.get('list_stage');
            if (listStage && !DEAL_LIST_STAGES.some(option => option.value === listStage))
                fail(422, 'validation_error', '无效的商机阶段。');
            if (listStage) items = items.filter(d => fixtureListState(state, d).list_stage === listStage);
            const includeListState = url.searchParams.get('include_list_state') === 'true' || Boolean(listStage);
            const listItems = items.map(d => ({ id: d.id, title: d.title, revision: d.revision, status: d.status, updated_at: d.updated_at, counterparty_name: d.parties[1]?.company_name ?? null, commercial_stage: d.commercial_stage, delivery_completed: d.delivery_completed, recommendation_state: d.recommendation.state, next_action: (() => { const action = sortOpenActions(d)[0]; return action ? { id: action.id, title: action.title } : null; })(), active_jobs: d.active_jobs, ...(includeListState ? fixtureListState(state, d) : { destination_market: null, list_stage: null, needs_attention: null, attention_context: null, attention_finding: null }) }));
            listItems.sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at) || left.id.localeCompare(right.id));
            return finish(paginate(url, listItems));
        }
        if (path[0] === 'deals' && path[1] === DELIVERY_TWIN_ID) {
            requireDeliveryDeal(state, path[1]);
            if (path[2] === 'revision' && method === 'GET') return finish({ revision: state.deliveryDeal.revision });
            if (path.length === 2 && method === 'GET')
                return finish(url.searchParams.get('include_activity') === 'false' ? { ...state.deliveryDeal, activity: [] } : state.deliveryDeal);
            if (path.length === 2 && method === 'PATCH') {
                revision(state.deliveryDeal.revision, body.base_revision);
                const previous = JSON.stringify([state.deliveryDeal.title, state.deliveryDeal.status, state.deliveryDeal.commercial_stage]);
                if (!['title', 'commercial_stage', 'status'].some(key => key in body))
                    fail(422, 'validation_error', '至少修改一个字段。');
                if (body.commercial_stage !== undefined && !['evaluating', 'preparing_quote', 'negotiating', 'won', 'lost'].includes(String(body.commercial_stage)))
                    fail(422, 'validation_error', '无效的商业阶段。');
                if (body.status !== undefined && !['active', 'archived'].includes(String(body.status)))
                    fail(422, 'validation_error', '无效的状态。');
                if (body.title !== undefined) {
                    if (typeof body.title !== 'string' || !body.title.trim())
                        fail(422, 'validation_error', '标题不能为空。');
                    state.deliveryDeal.title = body.title.trim();
                }
                if (body.commercial_stage !== undefined)
                    state.deliveryDeal.commercial_stage = body.commercial_stage as DealDetail['commercial_stage'];
                if (body.status !== undefined)
                    state.deliveryDeal.status = body.status as DealDetail['status'];
                if (previous !== JSON.stringify([state.deliveryDeal.title, state.deliveryDeal.status, state.deliveryDeal.commercial_stage]))
                    deliveryEvent(state, '已更新商机信息或商业阶段。');
                return finish(state.deliveryDeal);
            }
            if (path[2] === 'activity' && method === 'GET')
                return finish(paginate(url, state.deliveryDeal.activity));
            if (path[2] === 'delivery') {
                if (path.length === 3 && method === 'GET')
                    return finish(deliveryView(state.schedule, state.deliveryDeal.revision));
                if (path.length === 3 && method === 'PUT') {
                    rejectUnknown(body, ['base_revision', 'inputs'], '交付计划');
                    if (!Number.isInteger(body.base_revision) || Number(body.base_revision) < 1 || !isRecord(body.inputs))
                        fail(422, 'validation_error', '交付条件格式不正确。');
                    revision(state.deliveryDeal.revision, body.base_revision);
                    const inputs = fixtureInputs(body.inputs);
                    if (JSON.stringify(inputs) === JSON.stringify(state.schedule.record.inputs))
                        return finish(deliveryView(state.schedule, state.deliveryDeal.revision));
                    state.schedule.record.inputs = inputs;
                    state.schedule.record.latest_update = { actor: state.session.user.id, at: now(), message_id: null, text: '已更新交付条件' };
                    deliveryEvent(state, '已更新交付条件。');
                    return finish(deliveryView(state.schedule, state.deliveryDeal.revision));
                }
                if (path[3] === 'recovery' && method === 'POST') {
                    const decision = recoveryDecision(body);
                    revision(state.deliveryDeal.revision, decision.base_revision);
                    const before = scheduleView(state.schedule, state.deliveryDeal.id, state.deliveryDeal.title, state.deliveryDeal.revision);
                    const order = before.orders[0];
                    const current = order.assignment?.slot ?? order.infeasible_slot ?? fixedSlot(state.schedule.record);
                    if (!current || current.start !== decision.current_start)
                        fail(409, 'delivery_plan_changed', '验收排程已变更，请刷新后再确认。');
                    if (decision.decision === 'reschedule') {
                        if (!decision.new_start) fail(422, 'delivery_new_window_required', '请选择共享排程中的新时段。');
                        const target = before.slots.find(value => value.start === decision.new_start);
                        if (!target) fail(422, 'delivery_new_window_required', '请选择共享排程中的新时段。');
                        if (target.start === current.start) return finish(before);
                        const available = (order.recovery_windows ?? []).find(value => value.slot.start === target.start);
                        if (!available?.assignment) fail(409, 'delivery_new_window_unusable', '新时段无法满足验收或截货条件。');
                        const beforeRecord = JSON.stringify(state.schedule.record);
                        reschedule(state.schedule, state.session.user.id, target, now());
                        if (beforeRecord === JSON.stringify(state.schedule.record)) fail(409, 'delivery_new_window_unusable', '新时段无法满足验收或截货条件。');
                    } else {
                        if (['buyer', 'qa', 'qa_time', 'qa_video', 'decline_qa_time', 'decline_qa_video', 'decline_video'].includes(decision.decision) && !state.schedule.record.disruption)
                            fail(409, 'feishu_delivery_no_remote_plan', '当前没有可更新的视频验收计划。');
                        if (decision.decision === 'reopen_video' && !state.schedule.record.disruption?.buyer_video_declined)
                            fail(409, 'delivery_video_not_declined', '当前视频验收无需重新开启。');
                        const changedRecovery = addRecoveryReceipt(state.schedule, state.session.user.id, decision.decision, now());
                        if (!changedRecovery.changed) return finish(before);
                    }
                    deliveryEvent(state, '已更新验收排程与恢复决定。');
                    return finish(scheduleView(state.schedule, state.deliveryDeal.id, state.deliveryDeal.title, state.deliveryDeal.revision));
                }
            }
            fail(404, 'not_found', '请求的交付资源不存在。');
        }
        if (path[0] === 'deals') {
            requireDeal(state, path[1]);
            if (path[2] === 'revision' && method === 'GET') return finish({ revision: state.deal.revision });
            if (path[2] === 'delivery') {
                if (path.length === 3 && method === 'GET')
                    return finish(primaryDeliveryView(state));
                fail(404, 'not_found', '该商机尚未建立交付计划。');
            }
            if (path.length === 2) {
                if (method === 'GET')
                    return finish(url.searchParams.get('include_activity') === 'false' ? { ...state.deal, activity: [] } : state.deal);
                if (method === 'PATCH') {
                    revision(state.deal.revision, body.base_revision);
                    const previous=JSON.stringify([state.deal.title,state.deal.status,state.deal.commercial_stage]);
                    if(!['title','commercial_stage','status'].some(key=>key in body))fail(422,'validation_error','至少修改一个字段。');
                    if(body.commercial_stage!==undefined&&!['evaluating','preparing_quote','negotiating','won','lost'].includes(String(body.commercial_stage)))fail(422,'validation_error','无效的商业阶段。');
                    if(body.status!==undefined&&!['active','archived'].includes(String(body.status)))fail(422,'validation_error','无效的状态。');
                    if (body.title !== undefined) {
                        if (typeof body.title !== 'string' || !body.title.trim())
                            fail(422, 'validation_error', '标题不能为空。');
                        state.deal.title = body.title.trim();
                    }
                    if (body.commercial_stage !== undefined) {
                        if (!['evaluating', 'preparing_quote', 'negotiating', 'won', 'lost'].includes(String(body.commercial_stage)))
                            fail(422, 'validation_error', '无效的商业阶段。');
                        state.deal.commercial_stage = body.commercial_stage as DealDetail['commercial_stage'];
                    }
                    if (body.status !== undefined) {
                        if (!['active', 'archived'].includes(String(body.status)))
                            fail(422, 'validation_error', '无效的状态。');
                        state.deal.status = body.status as DealDetail['status'];
                    }
                    if(previous!==JSON.stringify([state.deal.title,state.deal.status,state.deal.commercial_stage]))event(state, '已更新商机信息或商业阶段。');
                    return finish(state.deal);
                }
            }
            if (path[2] === 'evidence' && method === 'GET') return finish(dealEvidence(state, path[3]));
            if (path[2] === 'activity' && method === 'GET')
                return finish(paginate(url, state.deal.activity));
            if (path[2] === 'refresh' && method === 'POST') {
                revision(state.deal.revision, body.base_revision);
                return finish(job(state, 'refresh'), 202);
            }
            if (path[2] === 'actions' && path[4] === 'resolve' && method === 'POST') {
                revision(state.deal.revision, body.base_revision);
                const action = state.deal.actions.find(a => a.id === path[3]);
                if (!action)
                    fail(404, 'not_found', '待办不存在。');
                if(action.state!=='open'||!action.allowed_commands.includes(body.command as 'acknowledge'|'dismiss'))fail(409,'action_state_changed','该行动已改变，请刷新后再操作。');
                if (typeof body.reason !== 'string' || !body.reason.trim())
                    fail(422, 'validation_error', '请填写操作说明。');
                if (body.command === 'acknowledge' && action.resolution_mode === 'acknowledgement') {
                    action.state = 'completed';
                    action.completed_at = now();
                }
                else if (body.command === 'dismiss') {
                    action.state = 'dismissed';
                }
                else
                    fail(422, 'invalid_action_command', '该任务需要补充证据，不能直接标记为已满足。');
                action.allowed_commands = [];
                event(state, '已记录待办处理结果；未确认的风险判定保持不变。', [], [action.id]);
                return finish(state.deal);
            }
            if (path[2] === 'requirements' && path[4] === 'review' && method === 'POST') {
                revision(state.deal.revision, body.base_revision);
                const requirement = state.deal.requirements.find(r => r.id === path[3]);
                if (!requirement)
                    fail(404, 'not_found', '要求不存在。');
                const decision = String(body.decision);
                const reason = String(body.reason ?? '').trim();
                if (!['accept', 'reject', 'correct', 'retire'].includes(decision) || !reason)
                    fail(422, 'validation_error', '请选择处理决定并填写理由。');
                const proposed = requirement.review_status === 'proposed';
                const active = ['accepted', 'legacy'].includes(requirement.review_status);
                if (!(proposed && decision !== 'retire' || active && ['correct', 'retire'].includes(decision)))
                    fail(409, 'review_state_changed', '该要求已被处理。');
                if (decision === 'correct') {
                    const label = (body.correction as { label?: string } | undefined)?.label?.trim();
                    if (!label) fail(422, 'validation_error', '请输入修订要求。');
                    const successor = { ...requirement, id: crypto.randomUUID(), label, review_status: 'accepted' as const, supersedes_id: requirement.id };
                    requirement.review_status = 'superseded';
                    state.deal.requirements.push(successor);
                    for (const finding of state.deal.findings) {
                        if (finding.requirement_id === requirement.id) finding.requirement_id = successor.id;
                    }
                } else {
                    requirement.review_status = decision === 'accept' ? 'accepted' : decision === 'reject' ? 'rejected' : 'retired';
                }
                event(state, reason);
                return finish(state.deal);
            }
        }
        if (path[0] === 'jobs' && method === 'GET') {
            const entry = state.jobs.get(path[1]);
            if (!entry)
                fail(404, 'not_found', '任务不存在。');
            entry.polls++;
            if (entry.value.status === 'queued')
                entry.value.status = 'running';
            else if (entry.value.status === 'running' && entry.polls >= 2)
                complete(state, entry);
            state.deal.active_jobs=state.deal.active_jobs.map(j=>j.id===entry.value.id?{...j,status:entry.value.status}:j);
            return finish(entry.value);
        }
        if (key === 'knowledge' && method === 'GET')
            return finish({ ...state.knowledge, proposed_claim_count: state.claims.filter(c => c.status === 'proposed' && c.subject.type !== 'deal').length });
        if (key === 'companies' && method === 'GET') {
            const q = url.searchParams.get('q')?.trim().toLowerCase();
            const rawCountry = url.searchParams.get('country');
            if (rawCountry !== null && !/^[A-Za-z]{2}$/.test(rawCountry)) fail(422, 'validation_error', '国家或地区代码不正确。');
            const country = rawCountry?.toUpperCase();
            if (country) url.searchParams.set('country', country);
            const companies = externalCompanies(state);
            const countries = url.searchParams.get('include_countries') === 'true'
                ? [...new Set(companies.flatMap(company => company.jurisdiction ? [company.jurisdiction] : []))].sort()
                : null;
            // Country options do not affect the cursor's result set.
            url.searchParams.delete('include_countries');
            const page = paginate(url, companies.filter(company =>
                (!q || company.legal_name.toLowerCase().includes(q)) && (!country || company.jurisdiction === country),
            ));
            return finish({
                ...page,
                items: page.items.map(company => {
                    const deals = [state.deal, state.deliveryDeal].filter(deal =>
                        deal.parties.some(party => party.company_id === company.id));
                    const products = [...new Map(deals.flatMap(deal => deal.product
                        ? [[deal.product.id, { id: deal.product.id, name: deal.product.name, sku: deal.product.sku }] as const]
                        : [])).values()];
                    return {
                        ...company,
                        linked_deal_count: deals.length,
                        active_deal_count: deals.filter(deal => deal.status === 'active').length,
                        linked_products: products,
                    };
                }),
                countries,
            });
        }
        if (path[0] === 'companies' && path.length === 2 && method === 'GET') {
            const company = companySummary(state, path[1]);
            if (!company) fail(404, 'not_found', '公司不存在。');
            const identifiers = state.claims.flatMap(c => c.subject.type === 'company' && c.subject.id === company.id && c.kind === 'legal_identifier' && c.status === 'accepted' ? [{ scheme: c.value.scheme, jurisdiction: c.value.jurisdiction, value: c.value.identifier, evidence_id: c.evidence_ids[0] }] : []);
            const detail: CompanyDetail = { ...company, identifiers, linked_deals: companyDeals(state, company.id) };
            return finish(detail);
        }
        if (path[0] === 'evidence' && path.length === 2 && method === 'GET') {
            return finish(sharedEvidence(state, path[1], url.searchParams.get('subject_type'), url.searchParams.get('subject_id')));
        }
        if (key === 'claims' && method === 'GET') {
            const type = url.searchParams.get('subject_type'), subjectId = url.searchParams.get('subject_id'), status = url.searchParams.get('status');
            requireSubject(state, type, subjectId);
            return finish({ items: state.claims.filter(c => c.subject.type === type && c.subject.id === subjectId && (!status || c.status === status)), next_cursor: null });
        }
        if (path[0] === 'claims' && path.length === 2 && method === 'GET') {
            const claim = state.claims.find(c => c.id === path[1]);
            if (!claim)
                fail(404, 'not_found', '事实不存在。');
            return finish(claim);
        }
        if (path[0] === 'claims' && method === 'POST') {
            const claim = state.claims.find(c => c.id === path[1]);
            if (!claim)
                fail(404, 'not_found', '事实不存在。');
            const subject = body.subject as VersionedSubject;
            version(state, subject);
            if (subject.id !== claim.subject.id || subject.type !== claim.subject.type)
                fail(404, 'not_found', '事实不属于当前资料对象。');
            if (!String(body.reason ?? '').trim())
                fail(422, 'validation_error', '请填写处理说明。');
            if (path[2] === 'review') {
                if (claim.status !== 'proposed')
                    fail(409, 'review_state_changed', '该事实已被处理。');
                if (!['accept', 'reject'].includes(String(body.decision)))
                    fail(422, 'validation_error', '请选择有效决定。');
                return finish(job(state, 'review', { type: subject.type, id: subject.id }, claim.id, body.decision === 'accept'), 202);
            }
            if (path[2] === 'corrections') {
                const replacement = body.replacement as ClaimValue;
                if (!validClaimValue(replacement) || !Array.isArray(body.evidence_ids) || body.evidence_ids.length === 0 || !body.evidence_ids.every(id => typeof id === 'string'))
                    fail(422, 'validation_error', '更正需要结构化值与证据。');
                for (const evidenceId of body.evidence_ids as string[]) {
                    if (subject.type === 'deal') dealEvidence(state, evidenceId);
                    else sharedEvidence(state, evidenceId, subject.type, subject.id);
                }
                const next = { ...clone(claim), ...replacement, id: crypto.randomUUID(), status: 'proposed', supersedes_id: claim.id, evidence_ids: body.evidence_ids, created_at: now(), reviewed_at: null } as Claim;
                state.claims.push(next);
                return finish(next, 201);
            }
        }
        if (key === 'documents' && method === 'GET') {
            const type = url.searchParams.get('subject_type'), subjectId = url.searchParams.get('subject_id');
            requireSubject(state, type, subjectId);
            return finish({ items: state.deal.documents.filter(d => type === 'deal' && subjectId === state.deal.id || d.subject.type === type && d.subject.id === subjectId), next_cursor: null });
        }
        if (key === 'documents/upload-intents' && method === 'POST') {
            const subject = body.subject as VersionedSubject;
            version(state, subject);
            if (body.content_type !== 'application/pdf' || !String(body.file_name).toLowerCase().endsWith('.pdf'))
                fail(415, 'unsupported_media_type', '目前支持 PDF 文件。');
            const size = Number(body.size_bytes);
            if (!Number.isInteger(size) || size <= 0)
                fail(422, 'upload_invalid', '文件为空。');
            if (size > 6000000)
                fail(413, 'upload_too_large', 'PDF 文件需小于 6 MB。');
            if (body.action_id) {
                const a = state.deal.actions.find(a => a.id === body.action_id);
                if (subject.type !== 'deal' || !a || a.resolution_mode !== 'evidence' || a.state !== 'open')
                    fail(422, 'invalid_action_command', '请选择当前商机的证据待办。');
            }
            if(body.document_id){const existing=state.deal.documents.find(d=>d.id===body.document_id);if(!existing||existing.subject.type!==subject.type||existing.subject.id!==subject.id)fail(404,'not_found','文档不属于当前资料对象。');}
            const upload: Upload = { id: crypto.randomUUID(), token: crypto.randomUUID(), subject, documentId: body.document_id ? String(body.document_id) : crypto.randomUUID(), versionId: crypto.randomUUID(), filename: String(body.file_name), size, finalised: false, expires: Date.now() + 600000, actionId: body.action_id ? String(body.action_id) : null };
            state.uploads.set(upload.id, upload);
            uploads.set(upload.id, { state, upload });
            return finish({ upload_intent_id: upload.id, document_id: upload.documentId, version_id: upload.versionId, upload: { url: `/api/v1/_fixture/uploads/${upload.id}?token=${upload.token}`, method: 'PUT', headers: { 'Content-Type': 'application/pdf' } }, expires_at: new Date(upload.expires).toISOString(), max_size_bytes: 6000000 }, 201);
        }
        if (path[0] === 'documents' && path[2] === 'versions' && path[4] === 'finalise' && method === 'POST') {
            const upload = state.uploads.get(String(body.upload_intent_id));
            if (!upload || upload.documentId !== path[1] || upload.versionId !== path[3])
                fail(404, 'not_found', '上传请求不存在。');
            if (Date.now() > upload.expires)
                fail(410, 'upload_intent_expired', '上传已过期。');
            if(!body.subject||upload.subject.type!==(body.subject as VersionedSubject).type||upload.subject.id!==(body.subject as VersionedSubject).id||('base_revision' in upload.subject?upload.subject.base_revision!==(body.subject as {base_revision:number}).base_revision:upload.subject.base_knowledge_revision!==(body.subject as {base_knowledge_revision:number}).base_knowledge_revision))fail(409,'stale_revision','上传对象或版本与原请求不一致。');
            version(state, body.subject as VersionedSubject);
            if (!upload.bytes)
                fail(422, 'upload_invalid', '请先上传文件。');
            if (upload.finalised)
                fail(409, 'upload_already_finalised', '文件已提交。');
            upload.finalised = true;
            const source = { ...clone(e204.provenance), provenance: "synthetic" as const };
            const previousDocument=state.deal.documents.find(d=>d.id===upload.documentId);
            const document: DocumentSummary = { id: upload.documentId, title: upload.filename, subject: { type: upload.subject.type, id: upload.subject.id }, latest_version: { id: upload.versionId, version_no: (previousDocument?.latest_version.version_no??0)+1, file_name: upload.filename, content_type: 'application/pdf', size_bytes: upload.size, parse_state: 'needs_review', source_snapshot_id: source.source_snapshot_id, provenance: source }, updated_at: now() };
            if(previousDocument)state.deal.documents=state.deal.documents.map(d=>d.id===document.id?document:d);else state.deal.documents.push(document);
            state.versions.set(document.latest_version.id,clone(document.latest_version));
            const accepted=job(state,'ingest',{type:upload.subject.type,id:upload.subject.id});state.jobs.get(accepted.job_id)!.uploadId=upload.id;return finish(accepted,202);
        }
        if(path[0]==='document-versions'&&method==='GET'){
            const document=state.versions.get(path[1]);
            if(!document)fail(404,'not_found','文档版本不存在。');
            if(path[2]==='file'){
                const token=crypto.randomUUID(),expires=Date.now()+300000;state.downloads.set(token,{versionId:path[1],expires});
                return finish({url:`/api/v1/document-versions/${path[1]}/content?token=${token}`,expires_at:new Date(expires).toISOString(),file_name:document.file_name,content_type:'application/pdf'});
            }
            if(path[2]==='content'){
                const grant=state.downloads.get(url.searchParams.get('token')??'');
                if(!grant||grant.versionId!==path[1]||Date.now()>grant.expires)fail(403,'operation_forbidden','文件链接已过期，请重新打开。');
                const upload=[...state.uploads.values()].find(u=>u.versionId===path[1]);const bytes=upload?.bytes??simplePdf();
                return new Response(bytes as BodyInit,{headers:{'Content-Type':'application/pdf','Cache-Control':'no-store','X-Data-Source':'fixtures'}});
            }
        }
        if (key === 'connections' && method === 'GET')
            return finish({ items: state.connections });
        if (path[0] === 'connections' && path[2] === 'resources') {
            const connection = state.connections.find(c => c.id === path[1]);
            if (!connection)
                fail(404, 'not_found', '连接不存在。');
            revision(connection.revision, body.base_revision);
            if (method === 'POST') {
                if (!['chat', 'document'].includes(String(body.resource_type)) || !String(body.external_id ?? '').trim())
                    fail(422, 'validation_error', '请填写资源类型和标识。');
                let resource = connection.resources.find(r => r.external_id === body.external_id);
                if (!resource) {
                    resource = { id: crypto.randomUUID(), resource_type: body.resource_type as 'chat' | 'document', external_id: String(body.external_id), title: String(body.external_id), enabled: true, access_status: 'unknown' };
                    connection.resources.push(resource);
                }
                connection.revision++;
                return finish({ connection, resource }, 201);
            }
            if (method === 'PATCH') {
                const resource = connection.resources.find(r => r.id === path[3]);
                if (!resource)
                    fail(404, 'not_found', '资源不存在。');
                if (typeof body.enabled !== 'boolean')
                    fail(422, 'validation_error', '无效的连接状态。');
                resource.enabled = body.enabled;
                connection.revision++;
                return finish(connection);
            }
        }
        if (key === 'members' && method === 'GET')
            return finish({ items: state.members });
        if (key === 'members' && method === 'POST') {
            if (!String(body.feishu_open_id ?? '').trim() || !['owner', 'editor', 'viewer'].includes(String(body.role)))
                fail(422, 'validation_error', '请填写成员标识与角色。');
            const member = state.members.find(m => m.feishu_open_id === body.feishu_open_id);
            if (member)
                return finish(member);
            const next: Member = { id: crypto.randomUUID(), user_id: crypto.randomUUID(), display_name: String(body.feishu_open_id), feishu_open_id: String(body.feishu_open_id), role: body.role as Member['role'], status: 'active', revision: 1 };
            state.members.push(next);
            return finish(next, 201);
        }
        if (path[0] === 'members' && method === 'PATCH') {
            const member = state.members.find(m => m.id === path[1]);
            if (!member)
                fail(404, 'not_found', '成员不存在。');
            revision(member.revision, body.base_revision);
            if(body.role===undefined&&body.status===undefined)fail(422,'validation_error','至少修改角色或成员状态。');
            if (member.role === 'owner' && (body.role && body.role !== 'owner' || body.status === 'disabled') && state.members.filter(m => m.role === 'owner' && m.status === 'active').length === 1)
                fail(409, 'last_owner_required', '工作区至少需要一名管理员。');
            if (body.role) {
                if (!['owner', 'editor', 'viewer'].includes(String(body.role)))
                    fail(422, 'validation_error', '无效的角色。');
                member.role = body.role as Member['role'];
            }
            if (body.status) {
                if (!['active', 'disabled'].includes(String(body.status)))
                    fail(422, 'validation_error', '无效的成员状态。');
                member.status = body.status as Member['status'];
            }
            member.revision++;
            return finish(member);
        }
        fail(404, 'not_found', '请求的资源不存在。');
    }
    catch (error) {
        if (error instanceof FixtureError)
            return result({ error: { code: error.code, message: error.message, details: error.details, request_id: crypto.randomUUID() } }, error.status);
        return result({ error: { code: 'fixture_failure', message: '本地接口数据处理失败。', details: {}, request_id: crypto.randomUUID() } }, 500);
    }
}
