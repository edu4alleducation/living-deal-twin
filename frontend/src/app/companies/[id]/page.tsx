import { CompanyProfileWorkspace } from "@/components/company-profile-workspace";

export default async function CompanyProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CompanyProfileWorkspace companyId={id} />;
}
