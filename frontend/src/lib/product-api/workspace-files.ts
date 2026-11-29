export type FileTarget = { kind: "deal" | "company" | "product"; id: string };

export type EnquiryAssessment = {
  status: "ready" | "needs_input" | "approved";
  title?: string;
  buyer?: string;
  market?: string;
  requirements?: string[];
  findings?: { kind: string; status: string; explanation: string }[];
  products?: { id: string; name: string }[];
  sources?: string[];
  deal_id?: string;
};

export type WorkspaceFile = {
  id: string;
  filename: string;
  folder_id: string | null;
  created_at: string;
  links: FileTarget[];
  assessment: EnquiryAssessment | null;
};

export type WorkspaceFolder = { id: string; name: string; parent_id: string | null };
export type WorkspaceFileList = { files: WorkspaceFile[]; folders: WorkspaceFolder[] };
export const companyFileCategories = {
  compliance: "合规资料",
  risk: "风险资料",
  product: "产品资料",
  other: "其他文件",
} as const;
export type CompanyFileCategory = keyof typeof companyFileCategories;

export function companyFilesHref(companyId: string, category?: CompanyFileCategory) {
  const params = new URLSearchParams({ company: companyId });
  if (category) params.set("category", category);
  return `/files?${params}`;
}

export type SavedChat = { id: string; title: string; active: boolean; deal_id?: string | null; mascot_slot?: number | null; closed?: boolean; completed?: boolean };
