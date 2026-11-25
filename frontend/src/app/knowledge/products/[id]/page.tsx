import { ProductKnowledgeWorkspace } from "@/components/knowledge-workspace";

export default async function ProductKnowledgePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ProductKnowledgeWorkspace productId={id} />;
}
