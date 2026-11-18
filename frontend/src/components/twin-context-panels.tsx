"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ErrorState, Icon, LoadingBlock } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { CompanyDetail, DealDetail } from "@/lib/product-api/types";

import { getCounterparties } from "./twin-overview";
import styles from "./twin-detail-sections.module.css";

const recommendationTitles: Record<DealDetail["recommendation"]["state"], string> = {
  investigate: "先调查",
  clarify_and_prepare: "澄清后准备",
  ready_for_next_step: "准备下一步",
  deprioritise: "暂缓推进",
};

export function RecommendationPanel({ deal, onActions, onActivity }: {
  deal: DealDetail;
  onActions: () => void;
  onActivity: () => void;
}) {
  const { recommendation } = deal;
  const nextAction = deal.actions.find((action) => action.state === "open");

  return (
    <div>
      <p className={styles.panelLabel}><Icon name="spark" size={18} />AI 建议</p>
      <h2 className={styles.contextTitle}>{recommendationTitles[recommendation.state]}</h2>
      <p className={styles.contextDescription}>{recommendation.summary}</p>
      {nextAction ? (
        <button type="button" className={styles.nextStep} onClick={onActions}>
          <span><small>下一步</small><strong>{nextAction.title}</strong></span>
          <Icon name="arrow" size={17} />
        </button>
      ) : null}
      <div className={styles.contextLinks}>
        {deal.actions.length > 0 && !nextAction ? <button type="button" className={styles.sourceButton} onClick={onActions}>查看行动</button> : null}
        <button type="button" className={styles.sourceButton} onClick={onActivity}><Icon name="activity" size={14} />活动记录</button>
      </div>
    </div>
  );
}

export function CounterpartyPanel({ deal, onEvidence }: {
  deal: DealDetail;
  onEvidence: (companyId: string, evidenceId: string) => void;
}) {
  const parties = getCounterparties(deal);
  const [companyId, setCompanyId] = useState(parties[0]?.company_id ?? "");
  const party = parties.find((item) => item.company_id === companyId) ?? parties[0];
  const selectedId = party?.company_id ?? "";
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    id: string;
    attempt: number;
    company?: CompanyDetail;
    error?: string;
  } | null>(null);
  const current = result?.id === selectedId && result.attempt === attempt ? result : null;
  const company = current?.company;

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    productApi.getCompany(selectedId).then((record) => {
      if (!cancelled) setResult({ id: selectedId, attempt, company: record });
    }).catch((error: unknown) => {
      if (!cancelled) setResult({
        id: selectedId,
        attempt,
        error: error instanceof ApiError ? error.message : "交易方资料暂时无法读取。",
      });
    });
    return () => { cancelled = true; };
  }, [selectedId, attempt]);

  const linkedDeals = company?.linked_deals.filter((item) => item.id !== deal.id) ?? [];

  return (
    <div>
      <p className={styles.panelLabel}><Icon name="building" size={18} />交易方资料</p>
      {parties.length > 1 ? (
        <select className={styles.partyPicker} aria-label="选择交易方" value={selectedId} onChange={(event) => setCompanyId(event.target.value)}>
          {parties.map((item) => <option key={item.id} value={item.company_id}>{item.company_name}</option>)}
        </select>
      ) : null}
      <h2 className={styles.contextTitle}>{company?.legal_name ?? party?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认"}</h2>
      {!selectedId ? <p className={styles.contextDescription}>此商机尚未关联公司档案。</p> : null}
      {selectedId && !current ? <div className={styles.contextDescription}><LoadingBlock lines={2} /></div> : null}
      {current?.error ? <ErrorState message={current.error} onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {company ? (
        <>
          <p className={styles.contextDescription}>{company.description ?? "公司简介尚未补充。"}</p>
          <dl className={styles.companyFacts}>
            <div><dt>注册地</dt><dd>{company.jurisdiction ?? "未提供"}</dd></div>
            {company.identifiers.map((identifier) => (
              <div key={`${identifier.scheme}:${identifier.value}:${identifier.evidence_id}`}>
                <dt>{identifier.scheme}</dt>
                <dd>{identifier.value}{identifier.jurisdiction ? ` · ${identifier.jurisdiction}` : ""}</dd>
                <button type="button" className={styles.sourceButton} onClick={() => onEvidence(company.id, identifier.evidence_id)}>查看来源</button>
              </div>
            ))}
          </dl>
          {linkedDeals.length ? (
            <ul className={styles.relatedDeals} aria-label="相关商机">
              {linkedDeals.map((item) => <li key={item.id}><Link href={`/twins/${item.id}`}>{item.title}<Icon name="arrow" size={14} /></Link></li>)}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
