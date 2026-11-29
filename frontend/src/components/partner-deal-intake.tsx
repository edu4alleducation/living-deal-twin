"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { Button, fieldClass, Icon } from "@/components/ui";
import { IntakeDialog } from "@/components/workspace-record-intake";
import { ApiError, productApi, workspaceRecordApi } from "@/lib/product-api/client";
import type { CompanyDetail, Knowledge } from "@/lib/product-api/types";
import styles from "./workspace-record-intake.module.css";

export function PartnerDealIntake({ company }: { company: CompanyDetail }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" tone="quiet" className="signal-button" onClick={() => setOpen(true)}><Icon name="plus" size={15} />新建关联商机</Button>
    {open ? <PartnerDealDialog company={company} close={() => setOpen(false)} /> : null}
  </>;
}

const workflows: Record<string, string> = {
  equipment: "完整设备出口",
  spares: "零部件与备件出口",
  buyer_inspection: "买方验收交付",
  document_review: "文件核验交付",
};

function PartnerDealDialog({ company, close }: { company: CompanyDetail; close: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [market, setMarket] = useState(company.jurisdiction ?? "");
  const [role, setRole] = useState<"buyer" | "distributor" | "partner">("partner");
  const [product, setProduct] = useState("");
  const [workflowOptions, setWorkflowOptions] = useState<string[]>([]);
  const [workflow, setWorkflow] = useState("");
  const [knowledge, setKnowledge] = useState<Knowledge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submissionId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    let cancelled = false;
    productApi.getKnowledge().then((data) => {
      if (!cancelled) setKnowledge(data);
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof ApiError ? reason.message : "无法读取制造商和产品。");
    });
    return () => { cancelled = true; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !knowledge?.manufacturer || !title.trim() || !market.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const deal = await workspaceRecordApi.createPartnerDeal(company.id, {
        submission_id: submissionId, title: title.trim(), market: market.trim(),
        counterparty_name: company.legal_name, counterparty_role: role,
      }, knowledge.manufacturer.id, product, workflow);
      close();
      router.push(`/twins/${encodeURIComponent(deal.id)}`);
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === "feishu_workflow_required"
          && Array.isArray(reason.details.workflows)) {
        setWorkflowOptions(reason.details.workflows.filter((value) => typeof value === "string"));
      }
      setError(reason instanceof ApiError ? reason.message : "未能创建商机，请重试。");
    } finally {
      setBusy(false);
    }
  }

  const ourCompany = knowledge?.manufacturer?.id === company.id;
  return <IntakeDialog title="新建关联商机" busy={busy} close={close}>
    <p>交易方 · {company.legal_name}</p>
    <form className={styles.content} onSubmit={(event) => { void submit(event); }}>
      <div className={styles.grid}>
        <label className={styles.field}><span>商机名称</span><input className={fieldClass()} value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={500} disabled={busy} /></label>
        <label className={styles.field}><span>目标市场</span><input className={fieldClass()} value={market} onChange={(event) => setMarket(event.target.value)} required maxLength={120} disabled={busy} /></label>
        <label className={styles.field}><span>交易角色</span><select className={fieldClass()} value={role} onChange={(event) => setRole(event.target.value as typeof role)} disabled={busy}>
          <option value="partner">合作伙伴</option><option value="buyer">买方</option><option value="distributor">经销商</option>
        </select></label>
        <label className={styles.field}><span>产品</span><select className={fieldClass()} value={product} onChange={(event) => setProduct(event.target.value)} disabled={busy}>
          <option value="">暂未确定</option>
          {knowledge?.products.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.name}</option>)}
        </select></label>
        {workflowOptions.length ? <label className={styles.field}><span>业务流程</span>
          <select className={fieldClass()} value={workflow} onChange={(event) => setWorkflow(event.target.value)} disabled={busy} required>
            <option value="">请选择流程</option>
            {workflowOptions.map((key) => <option key={key} value={key}>{workflows[key] ?? key}</option>)}
          </select>
        </label> : null}
      </div>
      {knowledge && !knowledge.manufacturer ? <p role="status">请先在「我们公司」添加制造商档案。</p> : null}
      {ourCompany ? <p role="status">请选择目标业务伙伴后新建商机。</p> : null}
      {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      <div className={styles.actions}><Button type="submit" disabled={busy || !knowledge?.manufacturer || ourCompany}>{busy ? "正在创建…" : "确认创建"}</Button></div>
    </form>
  </IntakeDialog>;
}
