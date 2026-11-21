"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { Icon } from "@/components/ui";
import { productApi } from "@/lib/product-api/client";
import { industries, type Industry, type MarketCatalog } from "./catalog";
import { groupLabels, homeMarket, markets, type Market } from "./markets";
import styles from "./workspace.module.css";

const Globe = dynamic(() => import("./globe").then((module) => module.ComplianceGlobe), {
  ssr: false,
  loading: () => <div className={styles.fallback} aria-hidden="true" />,
});

const options = Object.entries(industries) as [Industry, (typeof industries)[Industry]][];
const alphabetized = [...markets].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));

function flag(code: string) {
  return String.fromCodePoint(...Array.from(code, (letter) => 127397 + letter.charCodeAt(0)));
}

export function ComplianceWorkspace() {
  const [market, setMarket] = useState(homeMarket);
  const [industry, setIndustry] = useState<Industry>("machinery");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [catalog, setCatalog] = useState<{ key: string; data?: MarketCatalog }>();
  const [retry, setRetry] = useState(0);
  const resultsId = useId();
  const term = query.trim().toLowerCase();
  const results = alphabetized.filter(({ name, english, code, aliases }) =>
    [name, english, code, ...aliases].some((item) => item.toLowerCase().includes(term)));
  const selection = `${market.code}:${industry}`;
  const current = catalog?.key === selection ? catalog : undefined;
  const entries = current?.data?.entries ?? [];
  const hasIndustryRules = entries.some((entry) => !entry.kind);
  const hasCustomsRules = entries.some((entry) => entry.kind === "customs");

  useEffect(() => {
    let active = true;
    productApi.getComplianceCatalog(market.code, industry).then((data) => {
      if (active) setCatalog({ key: selection, data });
    }).catch(() => {
      if (active) setCatalog({ key: selection });
    });
    return () => { active = false; };
  }, [market.code, industry, selection, retry]);

  function choose(next: Market) {
    setMarket({ ...next });
    setQuery("");
    setActive(-1);
    setSearchOpen(false);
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

  return <div className={styles.workspace}>
    <header className={styles.heading}>
      <h1>全球合规</h1>
      <p>按市场与行业查看合规要求</p>
    </header>
    <div className={styles.layout}>
      <section className={styles.map} aria-label="全球市场地球">
        <Globe selected={market} onSelect={choose} />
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
          <div className={styles.selected}><Icon name="location" size={16} />{market.name}</div>
        </div>
        <div className={styles.credit}>
          <a href="https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/" target="_blank" rel="noreferrer">NASA Blue Marble</a>
          <span aria-hidden="true">·</span>
          <a href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">Natural Earth</a>
        </div>
      </section>

      <section className={styles.library} aria-labelledby="selected-compliance-market">
        <header className={styles.country} aria-live="polite">
          <span aria-hidden="true" className={styles.flag}>{flag(market.code)}</span>
          <div><h2 id="selected-compliance-market">{market.name}</h2><p>{groupLabels[market.group]}</p></div>
        </header>
        <div className={styles.industries} role="group" aria-label="选择行业">
          {options.map(([key, item]) => <button key={key} type="button" aria-pressed={key === industry}
            onClick={() => setIndustry(key)}>{item.label}</button>)}
        </div>
        <div className={styles.listHeading}>
          <h3>合规要求</h3>
          {current?.data ? <span>{hasIndustryRules ? "已整理行业条目" : hasCustomsRules ? "通用海关要求" : "官方查询入口"}</span> : null}
        </div>
        <div className={styles.cards} key={`${market.code}-${industry}`}>
          {!current ? <p role="status">正在读取合规库…</p> : !current.data ? <p role="alert">
            暂时无法读取合规库。 <button type="button" onClick={() => { setCatalog(undefined); setRetry((value) => value + 1); }}>重试</button>
          </p> : null}
          {entries.map((entry) => <details key={entry.title} className={styles.card}>
            <summary>
              <div><h4>{entry.title}</h4><p><span>{entry.kind === "guide" ? "查询指引" : entry.responsibility}</span><span>{entry.source[0].split(" · ")[0]}</span>{entry.discoveredBy ? <span>知乎发现</span> : null}</p></div>
              <span className={styles.chevron} aria-hidden="true"><Icon name="chevron" size={18} /></span>
            </summary>
            <div className={styles.details}>
              <dl><dt>适用范围</dt><dd>{entry.scope}</dd><dt>负责方</dt><dd>{entry.responsibility}</dd></dl>
              <p>{entry.detail}</p>
              <h5>需核对的资料</h5>
              <ul>{entry.documents.map((document) => <li key={document}>{document}</li>)}</ul>
              <div className={styles.sources}>
                {[entry.source, ...(entry.alternate ? [entry.alternate] : []), ...(entry.discoveredBy ? [entry.discoveredBy] : [])].map(([name, url]) =>
                  <a key={url} href={url} target="_blank" rel="noreferrer"><Icon name="arrow" size={15} />{name}</a>)}
              </div>
            </div>
          </details>)}
        </div>
        {current?.data ? <footer className={styles.libraryFooter}>
          <span>默认资料整理于 <time dateTime={current.data.reviewedOn}>{current.data.reviewedOn}</time></span>
          <p>{hasIndustryRules ? "具体要求按商品、用途和交易条件核对。" : "此行业提供官方查询入口，具体法规条目待补充。"}</p>
        </footer> : null}
      </section>
    </div>
  </div>;
}
