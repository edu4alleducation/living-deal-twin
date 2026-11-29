import { regionFlag, regionLabel } from "@/lib/display-format";

export function RegionLabel({ value, label }: { value: string | null | undefined; label?: string }) {
  const flag = regionFlag(value);
  return <>{flag ? <><span aria-hidden="true">{flag}</span>{" "}</> : null}{label ?? regionLabel(value)}</>;
}
