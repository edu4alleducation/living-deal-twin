import type { components } from "@/lib/generated/api";

type Schemas = components["schemas"];

/** The backend issue shape consumed by the buyer-stage quotation card. */
export type QuotationIssueSource = Pick<
  Schemas["SalesIssue"],
  "reference" | "number" | "issued_at" | "valid_to" | "terms" | "documents"
>;

export type QuotationReference = {
  reference: string;
  buyer: string;
  issuedOn: string;
  validTo: string | null;
  currency: string;
  lines: { sku: string; quantity: number; description: string; unitPrice: string; lineTotal: string }[];
  equipmentSubtotal: string;
  freightCharge: string | null;
  total: string;
  payment: string;
  delivery: string;
  notes: string[];
  documents: { id: string; language: string; label: string; url?: string }[];
};

function mills(value: string | null | undefined) {
  const price = value ?? "0";
  if (!/^\d+(?:\.\d{1,3})?$/.test(price)) return BigInt(0);
  const [whole, fraction = ""] = price.split(".");
  return BigInt(whole) * BigInt(1000) + BigInt(fraction.padEnd(3, "0"));
}

function amount(value: bigint) {
  const whole = (value / BigInt(1000)).toLocaleString("en");
  const fraction = String(value % BigInt(1000)).padStart(3, "0").replace(/0$/, "");
  return `${whole}.${fraction}`;
}

const languageNames: Record<string, string> = {
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  en: "English",
  de: "Deutsch",
};

/** Format one backend-issued quote for the buyer-stage presentation. */
export function quotationReferenceFromIssue(
  buyer: string,
  issue: QuotationIssueSource,
  fileUrls: Record<string, string> = {},
  noteLanguage?: string,
): QuotationReference {
  const terms = issue.terms;
  const languages = terms.languages ?? [];
  const language = noteLanguage && languages.includes(noteLanguage) ? noteLanguage : languages[0];
  const lines = (terms.lines ?? []).map(line => ({
    sku: line.sku,
    quantity: line.quantity,
    description: line.description,
    unitPrice: amount(mills(line.unit_price)),
    lineTotal: amount(mills(line.unit_price) * BigInt(line.quantity)),
  }));
  const equipmentSubtotal = (terms.lines ?? []).reduce(
    (sum, line) => sum + mills(line.unit_price) * BigInt(line.quantity),
    BigInt(0),
  );
  const freightCharge = terms.freight?.charge == null ? null : mills(terms.freight.charge);
  const balance = terms.balance_due === "shipment_documents" ? "凭约定装运单证支付" : "出厂验收后、发运前支付";
  const displayLanguages = new Intl.DisplayNames("zh-CN", { type: "language" });
  return {
    reference: issue.reference,
    buyer,
    issuedOn: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(issue.issued_at)),
    validTo: issue.valid_to,
    currency: terms.currency ?? "—",
    lines,
    equipmentSubtotal: amount(equipmentSubtotal),
    freightCharge: freightCharge === null ? null : amount(freightCharge),
    total: amount(equipmentSubtotal + (freightCharge ?? BigInt(0))),
    payment: `订单确认后支付 ${terms.deposit_percent}%；余款 ${100 - terms.deposit_percent}% ${balance}`,
    delivery: [terms.delivery_term, terms.delivery_place].filter(Boolean).join(" · "),
    notes: (terms.notes?.[language ?? ""] ?? "")
      .split(/\n\s*\n/)
      .map(note => note.trim())
      .filter(Boolean),
    documents: Object.entries(issue.documents).map(([code, id]) => ({
      id,
      language: code,
      label: `${languageNames[code] ?? displayLanguages.of(code) ?? code} PDF`,
      url: fileUrls[id],
    })),
  };
}
