"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { Icon } from "@/components/ui";
import { invalidateApiRead } from "@/lib/product-api/client";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { ComplianceLibrary } from "./library";
import { CountryTwinsDialog } from "./country-twins-dialog";
import { homeMarket, markets, type Market } from "./markets";
import styles from "./workspace.module.css";
import { loadRelationships, type MarketRelationship } from "./relationships";

const Globe = dynamic(() => import("./globe").then((module) => module.ComplianceGlobe), {
  ssr: false,
  loading: () => <div className={styles.fallback} data-loading="true" role="status">正在加载地球…</div>,
});

const EMPTY_COMPANIES: MarketRelationship["companies"] = [];
const alphabetized = [...markets].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));

function flag(code: string) {
  return String.fromCodePoint(...Array.from(code, (letter) => 127397 + letter.charCodeAt(0)));
}

export function ComplianceWorkspace({ visible = true }: { visible?: boolean }) {
  const [market, setMarket] = useState(homeMarket);
  const [twinsOpen, setTwinsOpen] = useState(false);
  const [country, setCountry] = useState<string>();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [relationships, setRelationships] = useState<MarketRelationship[]>([]);
  const [relationshipError, setRelationshipError] = useState(false);
  const [relationshipsReady, setRelationshipsReady] = useState(false);
  const [relationshipRetry, setRelationshipRetry] = useState(0);
  const relationshipReadVersion = useApiReadVersion("getCompanyRelationships", []);
  const related = relationships.find(item => item.code === market.code);
  const relatedTwinCount = new Set(related?.companies.flatMap(item => item.deals.map(deal => deal.id)) ?? []).size;
  const markers = relationships.flatMap(item => { const location = markets.find(market => market.code === item.code); return location ? [{ market: location, companyCount: item.companies.length, activeDeals: item.activeDeals, incomplete: item.companies.some(company => company.unavailable) }] : []; });

  useEffect(() => {
    if (!visible) return;
    let active = true;
    loadRelationships().then(items => { if (active) { setRelationships(items); setRelationshipsReady(true); setRelationshipError(false); } }).catch(() => { if (active) { setRelationshipError(true); setRelationshipsReady(false); } });
    return () => { active = false; };
  }, [relationshipRetry, relationshipReadVersion, visible]);
  const resultsId = useId();
  const term = query.trim().toLowerCase();
  const results = alphabetized.filter(({ name, english, code, aliases }) =>
    [name, english, code, ...aliases].some((item) => item.toLowerCase().includes(term)));
  function choose(next: Market) {
    setMarket({ ...next });
    setCountry(next.code);
    setQuery("");
    setActive(-1);
    setSearchOpen(false);
  }

  function retryRelationships() {
    invalidateApiRead("getCompanyRelationships");
    setRelationshipRetry(value => value + 1);
  }

  function filterCountry(code: string | undefined) {
    setCountry(code);
    const next = markets.find(item => item.code === code);
    if (next) setMarket({ ...next });
  }

  function searchKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setSearchOpen(false);
      setActive(-1);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSearchOpen(true);
      if (results.length) {
        const next = event.key === "ArrowDown"
          ? (active + 1) % results.length
          : active <= 0 ? results.length - 1 : active - 1;
        setActive(next);
        document.getElementById(`${resultsId}-${next}`)?.scrollIntoView({ block: "nearest" });
      }
    } else if (event.key === "Enter" && searchOpen && results.length) {
      event.preventDefault();
      choose(results[active] ?? results[0]);
    }
  }

  return <div className={styles.workspace} data-compliance-visible={visible}>
    <header className={styles.heading}>
      <h1>全球合规</h1>
    </header>
    <div className={styles.layout}>
      <section className={styles.map} aria-label="全球市场地球">
        <div className={styles.mapVisual}>
        <Globe visible={visible} selected={market} onSelect={choose} relationships={markers} />
        <div className={styles.mapTools}>
          <div className={styles.search} onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setSearchOpen(false);
              setActive(-1);
            }
          }}>
            <label htmlFor="compliance-market-search"><Icon name="search" size={19} /></label>
            <input id="compliance-market-search" role="combobox" aria-label="搜索国家或地区"
              aria-autocomplete="list" aria-expanded={searchOpen} aria-controls={searchOpen ? resultsId : undefined}
              aria-activedescendant={searchOpen && results[active] ? `${resultsId}-${active}` : undefined}
              autoComplete="off" placeholder="搜索国家或地区" value={query}
              onFocus={() => setSearchOpen(true)} onClick={() => setSearchOpen(true)} onKeyDown={searchKeys}
              onChange={(event) => { setQuery(event.target.value); setActive(-1); setSearchOpen(true); }} />
            {searchOpen ? <div id={resultsId} role="listbox" aria-label="可选市场" className={styles.results}>
              {results.length ? results.map((result, index) =>
                <div key={result.code} id={`${resultsId}-${index}`} role="option" aria-selected={index === active}
                  onMouseDown={(event) => event.preventDefault()} onClick={() => choose(result)}>
                  <span aria-hidden="true">{flag(result.code)}</span><strong>{result.name}</strong><small>{result.english}</small>
                </div>
              ) : <div role="presentation" className={styles.empty}>未找到市场，请尝试中文、英文或地区代码。</div>}
            </div> : null}
          </div>
          <div className={styles.selected}><Icon name="location" size={16} />{country ? `${markets.find(item => item.code === country)?.name ?? country} · 筛选中` : "全部市场"}{country ? <button type="button" onClick={() => setCountry(undefined)} aria-label="清除国家筛选"><Icon name="close" size={14} /></button> : null}</div>
        </div>
        <div className={styles.credit}>
          <a href="https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/" target="_blank" rel="noreferrer">NASA Blue Marble</a>
          <span aria-hidden="true">·</span>
          <a href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">Natural Earth</a>
        </div>
        </div>
        <section className={styles.marketConnections} aria-label="公司所在市场">
          <div className={styles.relationshipHeading}><h3>公司所在市场</h3>          <details className={`${styles.infoDisclosure} ${styles.markerDisclosure}`}>
            <summary><Icon name="info" size={15} />查看标记说明</summary>
            <div>
              <p><span><i className={styles.activeDot} />未归档商机 <i className={styles.inactiveDot} />无未归档商机</span></p>
              <p>标记显示公司注册国家或地区。</p>
              <p>地球可拖动旋转、滚动缩放；也可使用上方快捷入口。</p>
              {relationships.some(item => !markets.some(market => market.code === item.code)) ? <p>部分公司注册地未提供或暂未覆盖，仍可在公司页面查看。</p> : null}
            </div>
          </details></div>
          <div className={styles.marketButtons} role="region" aria-label="公司市场列表" tabIndex={0}>{markers.map(item => <button type="button" key={item.market.code} aria-pressed={market.code === item.market.code} data-active={item.activeDeals > 0} onClick={() => choose(item.market)} aria-label={`${item.market.name} · ${item.companyCount} 家公司 · ${item.activeDeals ? `${item.activeDeals} 个未归档商机` : item.incomplete ? "商机关联待确认" : "无未归档商机"}`}>
            <i />{item.market.name}<span>{item.companyCount} 家公司 · {item.activeDeals ? `${item.activeDeals} 个未归档` : item.incomplete ? "商机关联待确认" : "无未归档商机"}</span>
          </button>)}</div>
          {!relationshipsReady && !relationshipError ? <p role="status">正在读取公司所在市场…</p> : null}

        </section>
        <button type="button" className={styles.countryTwinsButton} aria-haspopup="dialog" aria-expanded={twinsOpen} onClick={() => setTwinsOpen(true)}>
          <Icon name="briefcase" size={17} />
          <span>查看{market.name}商机</span>
          <span className={styles.countryTwinCount}>{relationshipError ? "暂不可用" : relationshipsReady ? `${relatedTwinCount} 笔` : "读取中…"}</span>
          <Icon name="chevron" size={16} />
        </button>
      </section>

      <section className={styles.library} aria-label="合规资料库">
        <ComplianceLibrary visible={visible} country={country} onCountryChange={filterCountry} />
      </section>
    </div>
    {twinsOpen && visible ? <CountryTwinsDialog
      key={market.code}
      countryName={market.name}
      companies={related?.companies ?? EMPTY_COMPANIES}
      loading={!relationshipsReady && !relationshipError}
      error={relationshipError}
      onRetry={retryRelationships}
      onClose={() => setTwinsOpen(false)}
    /> : null}
  </div>;
}
