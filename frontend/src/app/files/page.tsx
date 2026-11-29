import { WorkspaceShell } from "@/components/app-shell";
import { companyFileCategories, type CompanyFileCategory } from "@/lib/product-api/workspace-files";
import { FilesWorkspace } from "./workspace";

export default async function FilesPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { company, category, folder, selected } = await searchParams;
  const companyId = typeof company === "string" ? company : undefined;
  const companyCategory = typeof category === "string" && Object.hasOwn(companyFileCategories, category)
    ? category as CompanyFileCategory : undefined;
  const initialFolder = !companyId && typeof folder === "string" ? folder : undefined;
  const initialFile = typeof selected === "string" ? selected : undefined;
  return <WorkspaceShell active="/files" title={companyId ? "公司文件" : "文件"}>
    <FilesWorkspace key={`${companyId ?? ""}:${companyCategory ?? ""}:${initialFolder ?? ""}:${initialFile ?? ""}`}
      companyId={companyId} companyCategory={companyCategory} initialFolder={initialFolder} initialFile={initialFile} />
  </WorkspaceShell>;
}
