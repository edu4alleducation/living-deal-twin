"use client";

import dynamic from "next/dynamic";
import Link from "@/components/workspace-link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { ComplianceLibrary } from "./library";
import { CountrySelector } from "./filter-selector";
import { markets, type Market } from "./markets";
import styles from "./workspace.module.css";
import { activeTwinsQuery, loadActiveTwins } from "./active-twins";

const Globe = dynamic(() => import("./globe").then(module => module.ComplianceGlobe), {
  ssr: false,
  loading: () => <div className={styles.fallback} data-loading="true" role="status">正在加载地球…</div>,
});

export function ComplianceWorkspace({ visible = true }: { visible?: boolean }) {
  const [market, setMarket] = useState<Market>();
  const clearMarket = useCallback(() => setMarket(undefined), []);
  const [twins, setTwins] = useState<Awaited<ReturnType<typeof loadActiveTwins>>>();
  const [twinError, setTwinError] = useState(false);
  const dealsReadVersion = useApiReadVersion("listDeals", [activeTwinsQuery]);
  const dealCount = twinError ? "数量暂不可用" : !twins ? "读取中…"
    : market ? twins.countries.find(item => item.code === market.code)?.count ?? 0 : twins.total;
  const markers = useMemo(() => (twins?.countries ?? []).flatMap(item => {
    const location = markets.find(candidate => candidate.code === item.code);
    return location ? [{ market: location, activeDeals: item.count }] : [];
  }), [twins]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    loadActiveTwins().then(items => {
      if (active) { setTwins(items); setTwinError(false); }
    }).catch(() => { if (active) { setTwins(undefined); setTwinError(true); } });
    return () => { active = false; };
  }, [dealsReadVersion, visible]);

  return <div className={styles.workspace} data-compliance-visible={visible}>
    <ComplianceLibrary visible={visible} country={market?.code} clearMarket={clearMarket}
      marketSelector={<CountrySelector value={market?.code} onChange={code => setMarket(markets.find(item => item.code === code))} />}
      globe={<section className={styles.map} aria-label="全球市场地球">
        <div className={styles.mapVisual}>
          <Globe visible={visible} selected={market} onSelect={setMarket} relationships={markers} />
          <Link className={styles.countryTwinsButton} href={market ? `/twins?country=${market.code}&active=1` : "/twins?active=1"} prefetch={false}>
            查看商机（{dealCount}）
          </Link>
        </div>
      </section>} />
  </div>;
}
