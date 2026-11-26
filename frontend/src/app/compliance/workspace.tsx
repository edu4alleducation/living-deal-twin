"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

import { shortRecordId } from "@/lib/display-format";
import { Icon } from "@/components/ui";
import { invalidateApiRead, productApi } from "@/lib/product-api/client";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { industries, type Industry, type MarketCatalog } from "./catalog";
import { groupLabels, homeMarket, markets, type Market } from "./markets";
import styles from "./workspace.module.css";
import { loadRelationships, type MarketRelationship } from "./relationships";

const Globe = dynamic(() => import("./globe").then((module) => module.ComplianceGlobe), {
  ssr: false,
  loading: () => <div className={styles.fallback} data-loading="true" role="status">正在加载地球…</div>,
});

const options = Object.entries(industries) as [Industry, (typeof industries)[Industry]][];
const alphabetized = [...markets].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));

function flag(code: string) {
  return String.fromCodePoint(...Array.from(code, (letter) => 127397 + letter.charCodeAt(0)));
}

export function ComplianceWorkspace({ visible = true }: { visible?: boolean }) {
  const [market, setMarket] = useState(homeMarket);
  const [industry, setIndustry] = useState<Industry>("machinery");
  const [query, setQuery] = useState("");
  const [referenceQuery, setReferenceQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [catalog, setCatalog] = useState<{ key: string; data?: MarketCatalog }>();
  const [retry, setRetry] = useState(0);
  const [relationships, setRelationships] = useState<MarketRelationship[]>([]);
  const [relationshipError, setRelationshipError] = useState(false);
  const [relationshipsReady, setRelationshipsReady] = useState(false);
  const [relationshipRetry, setRelationshipRetry] = useState(0);
  const relationshipReadVersion = useApiReadVersion("getCompanyRelationships", []);
  const related = relationships.find(item => item.code === market.code);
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
  const selection = `${market.code}:${industry}`;
  const catalogReadVersion = useApiReadVersion("getComplianceCatalog", [market.code, industry]);
  const current = catalog?.key === selection ? catalog : undefined;
  const entries = current?.data?.entries ?? [];
  const matchingEntries = entries.filter(entry => [entry.title, entry.detail, entry.scope ?? "", ...(entry.documents ?? [])].join(" ").toLocaleLowerCase().includes(referenceQuery.trim().toLocaleLowerCase()));
  const hasIndustryRules = entries.some((entry) => !entry.kind);
  const hasCustomsRules = entries.some((entry) => entry.kind === "customs");

  useEffect(() => {
    if (!visible) return;
    let active = true;
    productApi.getComplianceCatalog(market.code, industry).then((data) => {
      if (active) setCatalog({ key: selection, data });
    }).catch(() => {
      if (active) setCatalog({ key: selection });
    });
    return () => { active = false; };
  }, [market.code, industry, selection, retry, catalogReadVersion, visible]);

  function choose(next: Market) {
    setMarket({ ...next });
    setQuery("");
    setActive(-1);
    setSearchOpen(false);
  }

  function retryRelationships() {
    invalidateApiRead("getCompanyRelationships");
    setRelationshipRetry(value => value + 1);
  }

  function retryCatalog() {
    invalidateApiRead("getComplianceCatalog", market.code, industry);
    setCatalog(undefined);
    setRetry(value => value + 1);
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
      <p className={styles.breadcrumb}>全球合规</p>
      <h1>按市场与行业查看合规要求</h1>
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
          <div className={styles.selected}><Icon name="location" size={16} />{market.name}</div>
        </div>
        <div className={styles.credit}>
          <a href="https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/" target="_blank" rel="noreferrer">NASA Blue Marble</a>
          <span aria-hidden="true">·</span>
          <a href="https://www.naturalearthdata.com/" target="_blank" rel="noreferrer">Natural Earth</a>
        </div>
        </div>
        <section className={styles.marketConnections} aria-label="公司所在市场">
          <div className={styles.relationshipHeading}><h3>公司所在市场</h3><span><i className={styles.activeDot} />未归档商机 <i className={styles.inactiveDot} />无未归档商机</span></div>
          <div className={styles.marketButtons}>{markers.map(item => <button type="button" key={item.market.code} aria-pressed={market.code === item.market.code} data-active={item.activeDeals > 0} onClick={() => choose(item.market)} aria-label={`${item.market.name} · ${item.companyCount} 家公司 · ${item.activeDeals ? `${item.activeDeals} 个未归档商机` : item.incomplete ? "商机关联待确认" : "无未归档商机"}`}>
            <i />{item.market.name}<span>{item.companyCount} 家公司 · {item.activeDeals ? `${item.activeDeals} 个未归档` : item.incomplete ? "商机关联待确认" : "无未归档商机"}</span>
          </button>)}</div>
          {!relationshipsReady && !relationshipError ? <p role="status">正在读取公司所在市场…</p> : null}
          <details className={styles.infoDisclosure}>
            <summary><Icon name="info" size={15} />查看标记说明</summary>
            <div>
              <p>标记显示公司注册国家或地区。</p>
              <p>地球可拖动旋转、滚动缩放；也可使用上方快捷入口。</p>
              {relationships.some(item => !markets.some(market => market.code === item.code)) ? <p>部分公司注册地未提供或暂未覆盖，仍可在公司页面查看。</p> : null}
            </div>
          </details>
        </section>
      </section>

      <section className={styles.library} aria-labelledby="selected-compliance-market">
        <header className={styles.country} aria-live="polite">
          <span aria-hidden="true" className={styles.flag}>{flag(market.code)}</span>
          <div><h2 id="selected-compliance-market">{market.name}</h2><p>{groupLabels[market.group]}</p></div>
        </header>
        <section className={styles.relationships} aria-label="所选市场的公司与商机">
          <div className={styles.relationshipHeading}><h3>公司与商机</h3><span>公司注册地</span></div>
          {relationshipError ? <p role="alert">公司关联暂时无法读取。<button type="button" onClick={retryRelationships}>重试</button></p> : !relationshipsReady ? <p role="status">正在读取公司关联…</p> : related?.companies.length ? related.companies.map(({ company, deals, unavailable }) => <div key={company.id} className={styles.relationshipRow}>
            <Link href={`/companies/${company.id}`}>{company.legal_name}<Icon name="arrow" size={14} /></Link>
            {deals.length ? <details className={styles.relatedDeals}><summary>{deals.length} 个未归档商机</summary><ul>{deals.map(deal => <li key={deal.id}><Link href={`/twins/${deal.id}?from_company=${company.id}`}>{deal.title}<small>{shortRecordId(deal.id)}</small></Link></li>)}</ul></details> : <p>{unavailable ? <>商机关联暂未读取。<button type="button" onClick={retryRelationships}>重试</button></> : "暂无未归档商机"}</p>}
          </div>) : <p>此市场暂无已登记注册地的公司。</p>}
        </section>
        <div className={styles.industries} role="group" aria-label="选择行业">
          {options.map(([key, item]) => <button key={key} type="button" aria-pressed={key === industry}
            onClick={() => setIndustry(key)}>{item.label}</button>)}
        </div>
        <div className={styles.listHeading}>
          <h3>合规参考</h3>
          {current?.data ? <span>{hasIndustryRules ? "已整理行业条目" : hasCustomsRules ? "通用海关要求" : "官方查询入口"}</span> : null}
          {current?.data ? <time className={styles.reviewedOn} dateTime={current.data.reviewedOn}>资料整理于 {current.data.reviewedOn}</time> : null}
        </div>
        <label className={styles.referenceSearch}>
          <span className="sr-only">搜索当前市场合规参考</span><Icon name="search" size={17} />
          <input value={referenceQuery} onChange={event => setReferenceQuery(event.target.value)} placeholder="搜索标题、适用范围或所需资料" />
        </label>
        {current?.data ? <details className={styles.infoDisclosure}>
          <summary><Icon name="info" size={15} />查看参考说明</summary>
          <div>
            <p>通用参考；具体商机的适用性与完成状态请在 Twin 中核对。</p>
            <p>{hasIndustryRules ? "具体要求按商品、用途和交易条件核对。" : "此行业提供官方查询入口，具体法规条目待补充。"}</p>
          </div>
        </details> : null}
        <div className={styles.cards} key={`${market.code}-${industry}`}>
          {!current ? <p role="status">正在读取合规库…</p> : !current.data ? <p role="alert">
            暂时无法读取合规库。 <button type="button" onClick={retryCatalog}>重试</button>
          </p> : null}
          {current?.data && !matchingEntries.length ? <p className={styles.empty}>没有匹配的合规参考，请换一个关键词。</p> : null}
          {matchingEntries.map((entry) => <details key={entry.title} className={styles.card}>
            <summary>
              <div><h4>{entry.title}</h4><p><span>{entry.kind === "guide" ? "查询指引" : entry.kind === "customs" ? "海关要求" : "产品要求"}</span><span>{entry.source[0].split(" · ")[0]}</span>{entry.discoveredBy ? <span>知乎发现</span> : null}</p></div>
              <span className={styles.chevron} aria-hidden="true"><Icon name="chevron" size={18} /></span>
            </summary>
            <div className={styles.details}>
              <dl>{entry.scope ? <><dt>适用范围</dt><dd>{entry.scope}</dd></> : null}{entry.responsibility ? <><dt>通常负责方</dt><dd>{entry.responsibility}</dd></> : null}</dl>
              <p>{entry.detail}</p>
              {entry.documents?.length ? <><h5>{entry.kind === "guide" ? "查询所需信息" : "通常需核对的资料"}</h5><ul>{entry.documents.map((document) => <li key={document}>{document}</li>)}</ul></> : null}
              <div className={styles.sources}>
                {[entry.source, ...(entry.alternate ? [entry.alternate] : []), ...(entry.discoveredBy ? [entry.discoveredBy] : [])].map(([name, url]) =>
                  <a key={url} href={url} target="_blank" rel="noreferrer"><Icon name="arrow" size={15} />{name}</a>)}
              </div>
            </div>
          </details>)}
        </div>

      </section>
    </div>
  </div>;
}
