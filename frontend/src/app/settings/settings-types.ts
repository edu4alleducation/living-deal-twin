import type { components } from "@/lib/generated/api";

export const coreResponsibilities = {
  bd: "业务发展",
  engineering: "工程技术",
  qa: "质量核验",
  compliance: "合规审查",
} as const;

export type CoreResponsibility = keyof typeof coreResponsibilities;

export type AdditionalResponsibility = components["schemas"]["AdditionalResponsibility"];
export type WorkspaceSettings = components["schemas"]["WorkflowSettings"];

export const defaultResponsibilityLabels: Record<CoreResponsibility, string> = {
  bd: "外贸",
  engineering: "工程",
  qa: "质检",
  compliance: "合规",
};
