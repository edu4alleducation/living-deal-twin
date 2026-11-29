"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { ComplianceLibrary } from "./library";
import { CountrySelector } from "./filter-selector";
import { markets, type Market } from "./markets";
import styles from "./workspace.module.css";
import { loadRelationships, type MarketRelationship } from "./relationships";

const Globe = dynamic(() => import("./globe").then(module => module.ComplianceGlobe), {
  ssr: false,
  loading: () => <div className={styles.fallback} data-loading="true" role="status">正在加载地球…</div>,
});
export function ComplianceWorkspace({ visible = true }: { visible?: boolean }) {
  const [market, setMarket] = useState<Market>();
  const [relationships, setRelationships] = useState<MarketRelationship[]>();
  const [relationshipError, setRelationshipError] = useState(false);
  const relationshipReadVersion = useApiReadVersion("getCompanyRelationships", []);
  const related = relationships?.find(item => item.code === market?.code);
  const companies = related?.companies ?? [];
  const relatedTwinCount = new Set(companies.flatMap(item => item.deals.map(deal => deal.id))).size;
  const dealCount = relationshipError ? "数量暂不可用" : relationships ? relatedTwinCount : "读取中…";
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

  return <div className={styles.workspace} data-compliance-visible={visible}>
    <ComplianceLibrary visible={visible} country={market?.code}
      marketSelector={<CountrySelector value={market?.code} onChange={code => setMarket(markets.find(item => item.code === code))} />}
      globe={<section className={styles.map} aria-label="全球市场地球">
        <div className={styles.mapVisual}>
          <Globe visible={visible} selected={market} onSelect={setMarket} relationships={markers} />
          <Link className={styles.countryTwinsButton} href={market ? `/twins?country=${market.code}` : "/twins"}>
            查看商机{market ? `（${dealCount}）` : ""}
          </Link>
        </div>
      </section>} />
  </div>;
}
