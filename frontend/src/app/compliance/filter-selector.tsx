"use client";

import { Dropdown } from "@/components/dropdown";
import { regionFlag, regionLabel } from "@/lib/display-format";
import { industries, type Industry } from "./catalog";
import { markets } from "./markets";

export type LibraryIndustry = Industry | "unclassified" | "";
const countryChoices = [...markets].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"))
  .map(({ code, name, english, aliases }) => ({ value: code, label: name, terms: [english, ...aliases], flag: regionFlag(code) }));
const industryChoices = Object.entries(industries).map(([value, item]) => ({ value, label: item.label }));

export function CountrySelector({ value, onChange, label = "搜索国家或地区", includeEu = false, showFlags = true }: {
  value?: string;
  onChange: (value: string) => void;
  label?: string;
  includeEu?: boolean;
  showFlags?: boolean;
}) {
  const options = [
    { value: "", label: "全部市场" },
    ...(includeEu ? [{ value: "EU", label: regionLabel("EU"), terms: ["European Union"], flag: regionFlag("EU") }] : []),
    ...countryChoices,
  ];
  return <Dropdown label={label} value={value ?? ""} options={showFlags ? options : options.map(option => ({ ...option, flag: undefined }))} onChange={onChange} searchable />;
}

export function IndustrySelector({ value, onChange, label = "行业", workspace = false }: {
  value: LibraryIndustry;
  onChange: (value: LibraryIndustry) => void;
  label?: string;
  workspace?: boolean;
}) {
  const options = [
    { value: "", label: "全部行业" },
    ...industryChoices,
    ...(workspace ? [{ value: "unclassified", label: "未分类" }] : []),
  ];
  return <Dropdown label={label} value={value} options={options} onChange={next => onChange(next as LibraryIndustry)} searchable />;
}
