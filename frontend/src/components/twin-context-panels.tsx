"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Dropdown } from "@/components/dropdown";
import { RegionLabel } from "@/components/region-label";
import { ErrorState, Icon, LoadingBlock } from "@/components/ui";
import { ApiError, productApi } from "@/lib/product-api/client";
import type { CompanyDetail, DealDetail } from "@/lib/product-api/types";

import { getCounterparties } from "./twin-overview";
import styles from "./twin-detail-sections.module.css";

export function CounterpartyPanel({ deal, onEvidence }: {
  deal: DealDetail;
  onEvidence: (companyId: string, evidenceId: string) => void;
}) {
  const parties = getCounterparties(deal);
  const partyOptions = parties
    .filter((item, index) => parties.findIndex(party => party.company_id === item.company_id) === index)
    .map(item => ({ value: item.company_id, label: item.company_name }));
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
      {partyOptions.length > 1 ? (
        <Dropdown className={styles.partyPicker} label="选择交易方" value={selectedId} onChange={setCompanyId}
          options={partyOptions} />
      ) : null}
      <h2 className={styles.contextTitle}>{company?.legal_name ?? party?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认"}</h2>
      {!selectedId ? <p className={styles.contextDescription}>此商机尚未关联公司档案。</p> : null}
      {selectedId && !current ? <div className={styles.contextDescription}><LoadingBlock lines={2} /></div> : null}
      {current?.error ? <ErrorState message={current.error} onRetry={() => setAttempt((value) => value + 1)} /> : null}
      {company ? (
        <>
          <p className={styles.contextDescription}>{company.description ?? "公司简介尚未补充。"}</p>
          <dl className={styles.companyFacts}>
            <div><dt>注册地</dt><dd><RegionLabel value={company.jurisdiction} /></dd></div>
            {company.identifiers.map((identifier) => (
              <div key={`${identifier.scheme}:${identifier.value}:${identifier.evidence_id}`}>
                <dt>{identifier.scheme}</dt>
                <dd>{identifier.value}{identifier.jurisdiction ? <> · <RegionLabel value={identifier.jurisdiction} /></> : null}</dd>
                <button type="button" className={styles.sourceButton} onClick={() => onEvidence(company.id, identifier.evidence_id)}>查看来源</button>
              </div>
            ))}
          </dl>
          {linkedDeals.length ? (
            <ul className={styles.relatedDeals} aria-label="相关商机">
              {linkedDeals.map((item) => <li key={item.id}><Link href={`/twins/${item.id}`} prefetch={false}>{item.title}<Icon name="arrow" size={14} /></Link></li>)}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
