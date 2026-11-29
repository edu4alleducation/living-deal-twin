import type { components } from "@/lib/generated/api";

export const industries = {
  machinery: { label: "工业机械与泵" },
  electrical: { label: "电气设备" },
  textiles: { label: "纺织品" },
} as const;

export type Industry = keyof typeof industries;
type Source = readonly [name: string, url: string];
export type Entry = {
  title: string;
  scope: string;
  responsibility: string;
  detail: string;
  documents: string[];
  source: Source;
  alternate?: Source;
  discoveredBy?: Source;
  kind?: "guide" | "customs" | "pdf";
};
export type MarketCatalog = { reviewedOn: string; entries: Entry[] };

export type OfficialCompliancePdf = components["schemas"]["OfficialCompliancePdf"];
