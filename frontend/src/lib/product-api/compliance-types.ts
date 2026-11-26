import type { Entry, Industry } from "@/app/compliance/catalog";

export type ComplianceOption = { id: string; label: string };
export type ComplianceDocumentType = "uploaded_pdf" | "external_reference" | "source_excerpt";
export type ComplianceReviewStatus = "pending" | "accepted" | "rejected";
export type ComplianceSearchParams = {
  scope?: "deals" | "all";
  kind?: "requirements" | "documents";
  q?: string;
  company_id?: string;
  product_id?: string;
  twin_id?: string;
  country?: string;
  document_type?: ComplianceDocumentType;
  review_status?: ComplianceReviewStatus;
  industry?: Industry;
  page?: number;
  page_size?: number;
};
export type ComplianceReferenceSearchParams = Pick<ComplianceSearchParams, "q" | "country" | "industry" | "page" | "page_size">;
export type ComplianceReferenceSaveResult = { item: ComplianceLibraryItem; already_added: boolean };
export type ComplianceSource = {
  id: string;
  label: string;
  url: string | null;
  quote: string | null;
  page_index: number | null;
  document_id: string | null;
};
export type ComplianceLibraryItem = {
  id: string;
  kind: "requirement" | "document" | "reference";
  finding_key: string | null;
  title: string;
  description: string;
  status: string | null;
  review_status: ComplianceReviewStatus | null;
  country: string | null;
  document_type: ComplianceDocumentType | null;
  twin: ComplianceOption | null;
  product: ComplianceOption | null;
  companies: ComplianceOption[];
  sources: ComplianceSource[];
  reference: Entry | null;
  in_workspace?: boolean;
};
export type ComplianceSearchResult = {
  items: ComplianceLibraryItem[];
  total: number;
  page: number;
  page_size: number;
};
export type ComplianceFilters = {
  companies: ComplianceOption[];
  products: ComplianceOption[];
  twins: ComplianceOption[];
  countries: ComplianceOption[];
};
