import { WorkspaceShell } from "@/components/app-shell";
import { companyFileCategories, type CompanyFileCategory } from "@/lib/product-api/workspace-files";
import { FilesWorkspace } from "./workspace";

export default async function FilesPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { company, category } = await searchParams;
  const companyId = typeof company === "string" ? company : undefined;
  const companyCategory = typeof category === "string" && Object.hasOwn(companyFileCategories, category)
    ? category as CompanyFileCategory : undefined;
  return <WorkspaceShell active="/files" title={companyId ? "公司文件" : "文件"}>
    <FilesWorkspace key={`${companyId ?? ""}:${companyCategory ?? ""}`} companyId={companyId} companyCategory={companyCategory} />
  </WorkspaceShell>;
}
