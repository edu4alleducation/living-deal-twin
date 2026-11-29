"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";

import { Icon } from "@/components/ui";
import { invalidateApiRead } from "@/lib/product-api/client";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { ComplianceLibrary } from "./library";
import { CountryTwinsDialog } from "./country-twins-dialog";
import { markets, type Market } from "./markets";
import styles from "./workspace.module.css";
import { loadRelationships, type MarketRelationship } from "./relationships";

const Globe = dynamic(() => import("./globe").then(module => module.ComplianceGlobe), {
  ssr: false,
  loading: () => <div className={styles.fallback} data-loading="true" role="status">正在加载地球…</div>,
});
const alphabetized = [...markets].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
const flag = (code: string) => String.fromCodePoint(...Array.from(code, letter => 127397 + letter.charCodeAt(0)));

export function ComplianceWorkspace({ visible = true }: { visible?: boolean }) {
  const [market, setMarket] = useState<Market>();
  const [twinsOpen, setTwinsOpen] = useState(false);
  const [relationships, setRelationships] = useState<MarketRelationship[]>();
  const [relationshipError, setRelationshipError] = useState(false);
  const relationshipReadVersion = useApiReadVersion("getCompanyRelationships", []);
  const related = relationships?.find(item => item.code === market?.code);
  const companies = related?.companies ?? [];
  const relatedTwinCount = new Set(companies.flatMap(item => item.deals.map(deal => deal.id))).size;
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
      marketSelector={<MarketSelector market={market} onSelect={setMarket} />}
      globe={<section className={styles.map} aria-label="全球市场地球">
        <div className={styles.mapVisual}>
          <Globe visible={visible} selected={market} onSelect={setMarket} relationships={markers} />
          {market && (relatedTwinCount > 0 || relationshipError) ? <button type="button" className={styles.countryTwinsButton}
            aria-haspopup="dialog" aria-expanded={twinsOpen} onClick={() => setTwinsOpen(true)}>
            查看商机{relationshipError ? "" : `（${relatedTwinCount}）`}
          </button> : null}
        </div>
      </section>} />
    {twinsOpen && market && visible ? <CountryTwinsDialog key={market.code} countryName={market.name} companies={companies}
      loading={!relationships && !relationshipError} error={relationshipError}
      onRetry={() => invalidateApiRead("getCompanyRelationships")} onClose={() => setTwinsOpen(false)} /> : null}
  </div>;
}

function MarketSelector({ market, onSelect }: { market?: Market; onSelect: (market?: Market) => void }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const term = query.trim().toLowerCase();
  const choices = alphabetized.filter(({ name, english, code, aliases }) =>
    [name, english, code, ...aliases].some(value => value.toLowerCase().includes(term)));
  const options = !term || "全部市场".includes(term) ? [undefined, ...choices] : choices;

  function close() {
    setOpen(false);
    setQuery("");
    setActive(-1);
  }

  function choose(next?: Market) {
    onSelect(next);
    close();
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (!options.length) return;
      const next = event.key === "ArrowDown" ? (active + 1) % options.length
        : active <= 0 ? options.length - 1 : active - 1;
      setActive(next);
      requestAnimationFrame(() => document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" }));
    } else if (event.key === "Enter" && open && options.length) {
      event.preventDefault();
      choose(options[Math.max(active, 0)]);
    }
  }

  return <div className={styles.search} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close();
  }}>
    {market && !open ? <span className={styles.flag} role="img" aria-label={`${market.name}旗帜`}>{flag(market.code)}</span> : null}
    <input role="combobox" aria-label="搜索国家或地区" aria-autocomplete="list" aria-expanded={open}
      aria-controls={open ? listId : undefined} aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
      autoComplete="off" placeholder="搜索国家或地区" value={open ? query : market?.name ?? "全部市场"}
      onFocus={event => event.currentTarget.select()} onClick={() => setOpen(true)} onKeyDown={keyDown}
      onChange={event => { setQuery(event.target.value); setActive(-1); setOpen(true); }} />
    <span className={styles.marketChevron} aria-hidden="true"><Icon name="chevron" size={14} /></span>
    {open ? <div id={listId} role="listbox" aria-label="可选市场" className={styles.options}>
      {options.length ? options.map((item, index) => <div key={item?.code ?? "all"} id={`${listId}-${index}`} role="option"
        aria-selected={item?.code === market?.code} data-active={index === active}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
        {item ? <span aria-hidden="true">{flag(item.code)}</span> : null}
        {item?.name ?? "全部市场"}
      </div>) : <div className={styles.empty}>未找到市场</div>}
    </div> : null}
  </div>;
}
