export type WorkspaceRecordKind = "company" | "product";
export type ReviewKind = WorkspaceRecordKind | "compliance";

export type RecordCitation = {
  field: string;
  value: string;
  file_id: string;
  page: number;
  quote: string;
};

export type RecordFile = { id: string; filename: string; url: string };

export type RecordReview = {
  file: RecordFile;
  fields: RecordCitation[];
  incomplete_pages: number[];
  excerpt: { page: number; quote: string } | null;
};

export type CompliancePdfPreview = {
  markets: { value: string; page: number; quote: string }[];
  excerpt: { page: number; quote: string } | null;
};

export type WorkspaceRecord = {
  id: string;
  name: string;
  jurisdiction: string | null;
  description: string | null;
  manufacturer_id: string | null;
  sku: string | null;
  revision: number;
  fields: Record<string, string>;
  sources: RecordCitation[];
  files: RecordFile[];
  default_inspection_minutes?: number | null;
};

export type RecordEdits = {
  id?: string;
  revision?: number;
  name: string;
  jurisdiction?: string | null;
  description?: string | null;
  our_company?: boolean;
  clear_fields?: string[];
  default_inspection_minutes?: number;
  manufacturer_id?: string;
  sku?: string;
  fields: Record<string, string>;
  file_ids: string[];
  sources: RecordCitation[];
};

export type ComplianceEdits = {
  file_id: string;
  title: string;
  jurisdiction: string | null;
  description: string;
  twin_ids: string[];
  company_ids: string[];
  product_ids: string[];
};
