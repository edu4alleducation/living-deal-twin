"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { productApi } from "@/lib/product-api/client";
import type { components } from "@/lib/generated/api";
import styles from "./twin-stage-delivery-preview.module.css";

export type DeliveryResearchTopic = Parameters<typeof productApi.researchDeliveryAction>[1];

export function DeliveryActionSources({ dealId, topic }: { dealId: string; topic: DeliveryResearchTopic }) {
  const [result, setResult] = useState<components["schemas"]["DeliveryResearch"]>();
  useEffect(() => {
    let active = true;
    productApi.researchDeliveryAction(dealId, topic)
      .then(data => { if (active) setResult(data); })
      .catch(() => { if (active) setResult({ status: "unavailable" }); });
    return () => { active = false; };
  }, [dealId, topic]);

  return <details className={styles.actionSources}>
    <summary><Image src="/artwork/sources/zhihu.png" width={16} height={16} alt="" unoptimized />知乎建议</summary>
    {!result ? <p role="status">正在查找相关建议…</p> :
      result.leads?.length ? <ul>{result.leads.map(lead => <li key={lead.url}>
        <a href={lead.url} target="_blank" rel="noreferrer">{lead.title}</a><p>{lead.action}</p>
      </li>)}</ul> : <p>{result.status === "unavailable" ? "知乎暂时无法查询。" : "暂未找到相关建议。"}</p>}
  </details>;
}
