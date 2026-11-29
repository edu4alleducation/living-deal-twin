import type { Entry, Industry } from "@/app/compliance/catalog";

export type ComplianceOption = { id: string; label: string };
export type ComplianceDocumentType = "uploaded_pdf" | "external_reference" | "source_excerpt";
export type ComplianceSearchParams = {
  q?: string;
  company_id?: string;
  product_id?: string;
  twin_id?: string;
  country?: string;
  industry?: Industry | "unclassified";
  document_type?: ComplianceDocumentType;
  page?: number;
  page_size?: number;
};
export type ComplianceReferenceSearchParams = {
  official?: boolean;
  q?: string;
  country?: string;
  industry?: Industry;
  page?: number;
  page_size?: number;
};
export type ComplianceReferenceSaveResult = { item: ComplianceLibraryItem; already_added: boolean };
export type ComplianceSource = {
  id: string;
  label: string;
  url: string | null;
  quote: string | null;
  page_index: number | null;
  document_id: string | null;
  twin_id?: string | null;
};
export type ComplianceLibraryItem = {
  id: string;
  title: string;
  description: string;
  document_type: ComplianceDocumentType;
  countries: string[];
  twins: ComplianceOption[];
  products: ComplianceOption[];
  companies: ComplianceOption[];
  sources: ComplianceSource[];
  reference: Entry | null;
  in_workspace: boolean;
};
export type ComplianceSearchResult = { items: ComplianceLibraryItem[]; total: number; page: number; page_size: number };
export type ComplianceFilters = {
  companies: ComplianceOption[];
  products: ComplianceOption[];
  twins: ComplianceOption[];
  countries: ComplianceOption[];
};
