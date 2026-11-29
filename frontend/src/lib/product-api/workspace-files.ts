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
export type SavedChat = { id: string; title: string; active: boolean };
