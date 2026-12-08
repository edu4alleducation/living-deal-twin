import "server-only";
import marketNames from "../../../../backend/app/data/market-names.json";
import officialPdfs from "../../../../backend/app/data/compliance-official-pdfs.json";
import type { components } from "@/lib/generated/api";
import type { DealListItem } from "@/lib/product-api/types";
import seed from "./seeded-cases.json";

type SeedCase = (typeof seed.cases)[number];
type SeedDocument = SeedCase["documents"][keyof SeedCase["documents"]];

const time = seed.captured_at;
const guestId = "30000000-0000-4000-8000-000000000090";
const workspaceId = "30000000-0000-4000-8000-000000000091";
const marketCode = (value: string | null) => Object.entries(marketNames)
  .find(([code, names]) => code === value || names.some(name => name === value))?.[0];
const manufacturer = { ...seed.manufacturer, knowledge_revision: 1, registered_address: "7 Yonggang Works Road, Ningbo, China" };
const products = [...new Map(seed.cases.flatMap(({ product }) =>
  product ? [[product.id, { ...product, knowledge_revision: 1, attributes: [] }] as const] : [],
)).values()];
const knowledge = { manufacturer, products, document_count: 0, proposed_claim_count: 0, setup_required: false };

export const guestDemos = seed.cases;

// The public seed is an audited projection of the saved demo reset state. It
// uses public fixture IDs and contains no session, workspace or live deal data.
const dealRows = guestDemos.map(demo => {
  const accepted = demo.commercial_stage === "won";
  const closed = demo.commercial_stage === "lost";
  const detail = {
    id: demo.id, title: demo.title, revision: demo.revision, status: "active", delivery_completed: false,
    commercial_stage: demo.commercial_stage, updated_at: demo.updated_at, manufacturer, product: demo.product,
    opportunity: demo.opportunity, parties: demo.parties, purchase_schedule: demo.purchase_schedule,
    requirements: demo.requirements, findings: demo.findings, recommendation: demo.recommendation,
    actions: demo.actions, activity: demo.activity, source_checked_at: demo.source_checked_at,
    source_check_status: demo.source_check_status, active_jobs: [], allowed_commands: [],
    documents: Object.values(demo.documents).map(({ document }) => document),
    evidence_sources: Object.values(demo.evidence).map(({ id, document_version_id, provenance }) => ({
      id, document_version_id, provenance,
    })),
    provenance: [...new Map(Object.values(demo.evidence).map(({ provenance }) =>
      [provenance.source_snapshot_id, provenance],
    )).values()],
  };
  const models = [...new Set(demo.purchase_schedule.map(item => item.model))];
  const listItem = {
    id: demo.id, title: demo.title, revision: demo.revision, status: "active",
    updated_at: demo.updated_at, commercial_stage: demo.commercial_stage, counterparty_name: demo.buyer.legal_name,
    delivery_completed: false, destination_market: demo.opportunity.market, needs_attention: !closed && !accepted,
    attention_context: demo.reference === "RA-26-204" ? "evidence" : null,
    next_action: demo.next_action, active_jobs: [], recommendation_state: demo.recommendation.state,
    list_stage: accepted ? "fulfillment" : closed ? "closed" : "verification",
    home_context: {
      buyer_name: demo.buyer.legal_name, model: models.join(" / ") || demo.product?.sku || "",
      market: demo.opportunity.market, company_ids: [demo.buyer.id, manufacturer.id],
      action_explanation: demo.action_explanation, quotation_started: Boolean(demo.record.quote),
    },
  } as DealListItem;
  return { demo, detail, listItem, accepted, closed };
}).sort((left, right) => Date.parse(right.demo.updated_at) - Date.parse(left.demo.updated_at));

const scheduled = dealRows.find(row => row.accepted);
const inputs = scheduled?.demo.record.inputs;
const freight = inputs?.freight?.[0];
const slot = seed.slots.find(slot => slot.start === inputs?.ready_at);
const schedule = {
  slots: seed.slots, unavailable_days: [], working_hours_configured: false,
  orders: scheduled && slot && freight ? [{
    deal_id: scheduled.demo.id, title: scheduled.demo.title, revision: scheduled.demo.revision,
    record: scheduled.demo.record,
    assignment: { slot, test_end: slot.end, freight, mode: "onsite", lateness_seconds: 0 },
  }] : [],
};
const buyers = [...new Map(dealRows.map(({ demo }) => [demo.buyer.id, {
  ...demo.buyer, relationship: "buyer", knowledge_revision: 1, updated_at: time, registered_address: null,
  active_deal_count: dealRows.filter(row => row.demo.buyer.id === demo.buyer.id && !row.closed).length,
  linked_products: products.filter(product => dealRows.some(row => row.demo.buyer.id === demo.buyer.id && row.detail.product?.id === product.id)),
}])).values()];
const list = <T,>(items: T[]) => ({ items, total: items.length, next_cursor: null });
const headers = { "X-Data-Source": "backend", "Cache-Control": "no-store" };
const reply = (payload: unknown, status = 200) => Response.json(payload, { status, headers });
function lookup<T>(items: Partial<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(items, key) ? items[key] : undefined;
}
const redirectToFile = (url: string) => new Response(null, { status: 307, headers: { ...headers, Location: url } });

export function guestRead(path: string[], url: URL) {
  const key = path.join("/");
  const query = url.searchParams;
  if (key === "session") return reply({
    user: { id: guestId, display_name: "访客" }, workspace: { id: workspaceId, name: "知球演示工作区", primary_company_id: manufacturer.id },
    role: "viewer", mode: "team", capabilities: [], csrf_token: "", expires_at: "2099-01-01T00:00:00Z",
  });
  if (key === "deals") {
    const search = (query.get("q") ?? "").toLocaleLowerCase();
    return reply(list(dealRows.filter(({ listItem, detail }) =>
      (!query.get("list_stage") || listItem.list_stage === query.get("list_stage"))
      && (!query.get("country") || marketCode(detail.opportunity.market) === query.get("country"))
      && (!query.get("destination_country") || marketCode(detail.opportunity.market) === query.get("destination_country"))
      && (!query.get("status") || listItem.status === query.get("status"))
      && [listItem.title, listItem.counterparty_name, listItem.home_context?.model].some(value => value?.toLocaleLowerCase().includes(search)),
    ).map(row => row.listItem)));
  }
  if (key === "chat/conversations") return reply(dealRows.map(({ demo, closed }) => ({
    id: demo.id, deal_id: demo.id, title: demo.title, mascot_slot: demo.mascot_slot,
    active: !closed, completed: false, closed,
  })));
  if (path[0] === "chat" && path[1] === "conversations") {
    const demo = guestDemos.find(item => item.id === path[2]);
    if (demo && path.length === 3) {
      const before = query.get("before");
      const matching = before ? demo.messages.filter(item => item.position < Number(before)) : demo.messages;
      const items = matching.slice(-40);
      return reply({ id: demo.id, deal_id: demo.id, title: demo.title, mascot_slot: demo.mascot_slot,
        next_cursor: matching.length > items.length ? items[0].position : null, items,
      });
    }
    if (demo && path[3] === "attachments" && path[5] === "file" && path.length === 6) {
      const file = lookup<string>(demo.attachments, path[4]);
      if (file) return redirectToFile(file);
    }
  }
  if (key === "delivery/schedule") return reply(schedule);
  if (key === "knowledge") return reply(knowledge);
  if (key === "companies") {
    const search = (query.get("q") ?? "").toLocaleLowerCase();
    return reply({ ...list(buyers.filter(buyer => buyer.legal_name.toLocaleLowerCase().includes(search)
      && (!query.get("country") || query.get("country") === buyer.jurisdiction))), countries: null });
  }
  if (path[0] === "companies" && path.length === 2) {
    const company = path[1] === manufacturer.id ? manufacturer : buyers.find(item => item.id === path[1]);
    if (company) {
      const linked = dealRows.filter(row => row.detail.parties.some(party => party.company_id === company.id));
      return reply({ ...company, identifiers: [], deal_ids: linked.map(row => row.demo.id),
        linked_deals: linked.map(({ demo }) => ({ id: demo.id, title: demo.title })) });
    }
  }
  if (["documents", "claims", "compliance/relationships"].includes(key)) return reply(list([]));
  if (key === "connections") return reply([]);
  if (key === "compliance/library/search" || key === "compliance/library/references") return reply({ items: [], total: 0, page: 1, page_size: 20 });
  if (key === "compliance/official-pdfs") return reply({ items: officialPdfs });
  if (key === "compliance/library/filters") return reply({ companies: [], products: [], twins: [], countries: [] });
  if (key === "files") {
    const folder = query.get("folder_id");
    return reply({ folders: seed.folders.filter(item => item.parent_id === folder),
      files: seed.files.filter(item => item.folder_id === folder).map(({ file: _file, ...item }) => item) });
  }
  if (path[0] === "files" && path[1] === "folders" && path[3] === "path" && path.length === 4) {
    const trail: typeof seed.folders = [];
    let folder = seed.folders.find(item => item.id === path[2]);
    while (folder) {
      trail.unshift(folder);
      const parent = folder.parent_id;
      folder = seed.folders.find(item => item.id === parent);
    }
    if (trail.length) return reply(trail);
  }
  if (path[0] === "files" && path[1] === "company" && (path[2] === manufacturer.id || buyers.some(item => item.id === path[2]))) {
    const files = seed.files.filter(item => item.links.some(link => link.kind === "company" && link.id === path[2]));
    return reply({ folders: [], files: path[3] && path[3] !== "product" ? [] : files.map(({ file: _file, ...item }) => item) });
  }
  if (path[0] === "files" && path.length <= 3) {
    const entry = seed.files.find(item => item.id === path[1]);
    if (entry) {
      const { file, ...view } = entry;
      if (path.length === 2) return reply(view);
      if (path[2] === "download") return redirectToFile(file);
    }
  }

  if (path[0] === "deals") {
    const row = dealRows.find(item => item.demo.id === path[1]);
    if (row) {
      const { demo, detail, accepted, closed } = row;
      const { record, revision } = demo;
      const subpath = path.slice(2).join("/");
      if (!subpath) return reply(detail);
      if (subpath === "revision") return reply({ revision });
      if (subpath === "activity") return reply(list<components["schemas"]["ActivityResponse"]>(demo.activity));
      if (path[2] === "evidence" && path.length === 4) {
        const evidence = lookup(demo.evidence as Partial<Record<string, unknown>>, path[3]);
        if (evidence) return reply(evidence);
      }
      if (subpath === "delivery") return reply({
        revision, phase: accepted ? "ongoing" : closed ? "rejected" : "review", record,
        blockers: accepted || closed ? [] : demo.packet.blockers,
        packet: closed ? null : demo.packet,
        screening_tasks: demo.screening_tasks,
      });
      if (subpath === "seller-quote") return reply({ base_revision: revision, draft: null, offers: record.sales_offers });
      if (accepted && subpath === "delivery/preparation") return reply({
        revision, inspection: record.inspection_checklist, dispatch: record.dispatch_draft,
        locked_prices: true, locked_freight: false, quotation_reference: record.sales_offers[0]?.reference ?? "",
        issues: record.dispatch_issues ?? [], procedures: [],
      });
      const documents = demo.documents as Record<string, SeedDocument>;
      if (path[2] === "seller-quote" && path[3] === "preview-layout" && path.length === 5) {
        const pdf = lookup(documents, query.get("document_id") ?? "");
        if (pdf && "pages" in pdf && pdf.pages) {
          return reply({ reference: record.sales_offers[0]?.reference, pdf: pdf.file, pages: pdf.pages });
        }
      }
      if (path[2] === "documents" && path[4] === "file" && path.length === 5) {
        const opened = lookup(documents, path[3]);
        if (opened) return redirectToFile(opened.file);
      }
    }
  }
  return reply({ error: { code: "not_found", message: "这项资料未包含在访客预览中。" } }, 404);
}
