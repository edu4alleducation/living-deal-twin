"use client";

import { useId, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/ui";
import { industries, type Industry } from "./catalog";
import { markets } from "./markets";
import styles from "./workspace.module.css";

type Choice = { code: string; name: string; terms?: string[]; flag?: string };
export type LibraryIndustry = Industry | "unclassified" | "";
const flag = (code: string) => String.fromCodePoint(...Array.from(code, letter => 127397 + letter.charCodeAt(0)));
const countryChoices: Choice[] = [...markets].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"))
  .map(({ code, name, english, aliases }) => ({ code, name, terms: [english, ...aliases], flag: flag(code) }));
const industriesChoices = Object.entries(industries).map(([code, item]) => ({ code, name: item.label }));

export function CountrySelector({ value, onChange, label = "搜索国家或地区", includeEu = false }: {
  value?: string;
  onChange: (value: string) => void;
  label?: string;
  includeEu?: boolean;
}) {
  const options = includeEu ? [{ code: "EU", name: "欧盟", terms: ["European Union"], flag: flag("EU") }, ...countryChoices] : countryChoices;
  return <FilterSelector label={label} all="全部市场" value={value ?? ""} choices={options} onChange={onChange} />;
}

export function IndustrySelector({ value, onChange, label = "行业", workspace = false }: {
  value: LibraryIndustry;
  onChange: (value: LibraryIndustry) => void;
  label?: string;
  workspace?: boolean;
}) {
  const choices = workspace ? [...industriesChoices, { code: "unclassified", name: "未分类" }] : industriesChoices;
  return <FilterSelector label={label} all="全部行业" value={value} choices={choices}
    onChange={next => onChange(next as LibraryIndustry)} />;
}

function FilterSelector({ label, all, value, choices, onChange }: {
  label: string;
  all: string;
  value: string;
  choices: Choice[];
  onChange: (value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const term = query.trim().toLowerCase();
  const selected = choices.find(choice => choice.code === value);
  const options = [{ code: "", name: all }, ...choices].filter(choice =>
    [choice.name, choice.code, ...(choice.terms ?? [])].some(item => item.toLowerCase().includes(term)));

  function close() {
    setOpen(false);
    setQuery("");
    setActive(-1);
  }

  function choose(next: Choice) {
    onChange(next.code);
    close();
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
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
    {selected?.flag && !open ? <span className={styles.flag} role="img" aria-label={`${selected.name}旗帜`}>{selected.flag}</span> : null}
    <input role="combobox" aria-label={label} aria-autocomplete="list" aria-expanded={open}
      aria-controls={open ? listId : undefined} aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
      autoComplete="off" placeholder={label} value={open ? query : selected?.name ?? (value || all)}
      onFocus={event => event.currentTarget.select()} onClick={() => setOpen(true)} onKeyDown={keyDown}
      onChange={event => { setQuery(event.target.value); setActive(-1); setOpen(true); }} />
    <span className={styles.marketChevron} aria-hidden="true"><Icon name="chevron" size={14} /></span>
    {open ? <div id={listId} role="listbox" aria-label={label} className={styles.options}>
      {options.length ? options.map((item, index) => <div key={item.code} id={`${listId}-${index}`} role="option"
        aria-selected={item.code === value} data-active={index === active}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
        {item.flag ? <span aria-hidden="true">{item.flag}</span> : null}{item.name}
      </div>) : <div className={styles.empty}>无匹配项</div>}
    </div> : null}
  </div>;
}
