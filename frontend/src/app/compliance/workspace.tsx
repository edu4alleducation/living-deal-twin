"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { productApi } from "@/lib/product-api/client";
import { ComplianceLibrary } from "./library";
import { CountrySelector } from "./filter-selector";
import { markets, type Market } from "./markets";
import styles from "./workspace.module.css";
import { loadRelationships, type MarketRelationship } from "./relationships";

const Globe = dynamic(() => import("./globe").then(module => module.ComplianceGlobe), {
  ssr: false,
  loading: () => <div className={styles.fallback} data-loading="true" role="status">正在加载地球…</div>,
});
const allDealsQuery = { status: "active", limit: 1 } as const;

export function ComplianceWorkspace({ visible = true }: { visible?: boolean }) {
  const [market, setMarket] = useState<Market>();
  const clearMarket = useCallback(() => setMarket(undefined), []);
  const [relationships, setRelationships] = useState<MarketRelationship[]>();
  const [relationshipError, setRelationshipError] = useState(false);
  const [allDealCount, setAllDealCount] = useState<number | null>();
  const relationshipReadVersion = useApiReadVersion("getCompanyRelationships", []);
  const dealsReadVersion = useApiReadVersion("listDeals", [allDealsQuery]);
  const related = relationships?.find(item => item.code === market?.code);
  const companies = related?.companies ?? [];
  const relatedTwinCount = new Set(companies.flatMap(item => item.deals.map(deal => deal.id))).size;
  const dealCount = market
    ? relationshipError ? "数量暂不可用" : relationships ? relatedTwinCount : "读取中…"
    : allDealCount === null ? "数量暂不可用" : allDealCount ?? "读取中…";
  const markers = useMemo(() => (relationships ?? []).flatMap(item => {
    const location = markets.find(candidate => candidate.code === item.code);
    return location ? [{
      market: location, companyCount: item.companies.length,
      activeDeals: new Set(item.companies.flatMap(company => company.deals.map(deal => deal.id))).size,
    }] : [];
  }), [relationships]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    loadRelationships().then(items => {
      if (active) { setRelationships(items); setRelationshipError(false); }
    }).catch(() => { if (active) setRelationshipError(true); });
    return () => { active = false; };
  }, [relationshipReadVersion, visible]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    productApi.listDeals(allDealsQuery).then(({ total }) => {
      if (active) setAllDealCount(total);
    }).catch(() => { if (active) setAllDealCount(null); });
    return () => { active = false; };
  }, [dealsReadVersion, visible]);

  return <div className={styles.workspace} data-compliance-visible={visible}>
    <ComplianceLibrary visible={visible} country={market?.code} clearMarket={clearMarket}
      marketSelector={<CountrySelector value={market?.code} onChange={code => setMarket(markets.find(item => item.code === code))} />}
      globe={<section className={styles.map} aria-label="全球市场地球">
        <div className={styles.mapVisual}>
          <Globe visible={visible} selected={market} onSelect={setMarket} relationships={markers} />
          <Link className={styles.countryTwinsButton} href={market ? `/twins?country=${market.code}&active=1` : "/twins?active=1"}>
            查看商机（{dealCount}）
          </Link>
        </div>
      </section>} />
  </div>;
}
