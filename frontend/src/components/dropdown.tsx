"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "./ui";
import styles from "./dropdown.module.css";

type DropdownOption = {
  value: string;
  label: string;
  tone?: "warn" | "good" | "muted";
  terms?: string[];
  flag?: string;
  lang?: string;
  disabled?: boolean;
};

type DropdownProps = {
  id?: string;
  label: string;
  value: string;
  options: readonly DropdownOption[];
  onChange: (value: string) => void;
  className?: string;
  searchable?: boolean;
  onSearch?: (query: string) => void;
  disabled?: boolean;
  required?: boolean;
  selectedValues?: readonly string[];
  customOption?: (query: string) => DropdownOption | undefined;
};

export function Dropdown({
  id, label, value, options, onChange, className, searchable, onSearch, disabled, required, selectedValues, customOption,
}: DropdownProps) {
  const listId = useId();
  const root = useRef<HTMLSpanElement>(null);
  const control = useRef<HTMLInputElement | HTMLButtonElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const typeahead = useRef({ term: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeValue, setActiveValue] = useState<string | null>(null);
  const expanded = open && !disabled;
  const term = query.trim().toLowerCase();
  const selected = options.find(option => option.value === value) ?? (searchable ? undefined : options[0]);
  const matches = term && !onSearch ? options.filter(option =>
    [option.label, option.value, ...(option.terms ?? [])].some(item => item.toLowerCase().includes(term))) : options;
  const custom = term && !options.some(option => option.value.toLowerCase() === term) ? customOption?.(query.trim()) : undefined;
  const visibleOptions = custom ? [...matches, custom] : matches;
  const activeIndex = visibleOptions.findIndex(option => option.value === activeValue && !option.disabled);

  function close() {
    setOpen(false);
    setQuery("");
    onSearch?.("");
    setActiveValue(null);
    typeahead.current = { term: "", at: 0 };
  }

  useLayoutEffect(() => {
    const popup = menu.current;
    const anchor = root.current;
    if (!expanded || !popup || !anchor) return;
    const viewport = window.visualViewport;

    const place = (event?: Event) => {
      if (event?.target === popup) return;
      const bounds = anchor.getBoundingClientRect();
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportWidth = viewport?.width ?? document.documentElement.clientWidth;
      const viewportHeight = viewport?.height ?? document.documentElement.clientHeight;
      const viewportRight = viewportLeft + viewportWidth;
      const viewportBottom = viewportTop + viewportHeight;
      // The anchor reports viewport pixels. CSS zoom scales the popup's inline lengths.
      const zoom = popup.currentCSSZoom ?? 1;
      const gutter = 8;
      const gap = 6;
      const width = Math.min(Math.max(bounds.width, 160), viewportWidth - gutter * 2);
      const below = viewportBottom - bounds.bottom - gap - gutter;
      const above = bounds.top - viewportTop - gap - gutter;
      const preferAbove = below < Math.min(popup.scrollHeight * zoom || 304, 304) && above > below;
      const left = Math.max(viewportLeft + gutter, Math.min(bounds.left, viewportRight - width - gutter));
      popup.style.left = `${left / zoom}px`;
      popup.style.width = `${width / zoom}px`;
      popup.style.maxHeight = `${Math.max(0, Math.min(preferAbove ? above : below, 304, viewportHeight * .55)) / zoom}px`;
      popup.style.top = preferAbove ? "auto" : `${(bounds.bottom + gap) / zoom}px`;
      popup.style.bottom = preferAbove ? `${(document.documentElement.clientHeight - bounds.top + gap) / zoom}px` : "auto";
    };

    // The top layer keeps the popup above scrolling panels and inside modal dialogs.
    popup.showPopover();
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      popup.hidePopover();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [expanded]);

  useLayoutEffect(() => {
    if (!expanded || activeIndex < 0) return;
    const popup = menu.current;
    const option = popup?.children[activeIndex] as HTMLElement | undefined;
    if (!popup || !option) return;
    const { top, bottom } = option.getBoundingClientRect();
    const viewport = popup.getBoundingClientRect();
    if (top < viewport.top) popup.scrollTop -= viewport.top - top;
    if (bottom > viewport.bottom) popup.scrollTop += bottom - viewport.bottom;
  }, [expanded, activeIndex]);

  function choose(option: DropdownOption) {
    if (disabled || option.disabled) return;
    control.current?.focus();
    if (searchable || option.value !== value) onChange(option.value);
    if (selectedValues) {
      setQuery("");
      setActiveValue(null);
    } else close();
  }

  function openMenu() {
    setOpen(true);
    if (!searchable) setActiveValue(selected && !selected.disabled ? selected.value : null);
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement | HTMLButtonElement>) {
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab" && expanded) {
      close();
      return;
    }
    const first = visibleOptions.find(option => !option.disabled);
    const last = visibleOptions.findLast(option => !option.disabled);
    const active = visibleOptions[activeIndex];

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!expanded && !searchable) {
        openMenu();
        if (!selected || selected.disabled) setActiveValue((event.key === "ArrowUp" ? last : first)?.value ?? null);
        return;
      }
      setOpen(true);
      const next = event.key === "ArrowDown"
        ? visibleOptions.slice(activeIndex + 1).find(option => !option.disabled) ?? first
        : visibleOptions.slice(0, Math.max(0, activeIndex)).findLast(option => !option.disabled) ?? last;
      setActiveValue(next?.value ?? null);
    } else if (!searchable && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      setOpen(true);
      setActiveValue((event.key === "Home" ? first : last)?.value ?? null);
    } else if ((event.key === "Enter" || (!searchable && event.key === " ")) && expanded) {
      event.preventDefault();
      const option = active ?? first;
      if (option) choose(option);
    } else if (!searchable && event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = event.timeStamp;
      const key = event.key.toLowerCase();
      const previous = now - typeahead.current.at < 600 ? typeahead.current.term : "";
      const prefix = previous === key ? key : previous + key;
      typeahead.current = { term: prefix, at: now };
      const after = activeIndex < 0 ? options.findIndex(option => option.value === value) : activeIndex;
      const candidates = prefix.length === 1 ? [...options.slice(after + 1), ...options.slice(0, after + 1)] : options;
      const match = candidates.find(option => !option.disabled && option.label.toLowerCase().startsWith(prefix));
      if (match) {
        event.preventDefault();
        setOpen(true);
        setActiveValue(match.value);
      }
    }
  }

  function setControl(node: HTMLInputElement | HTMLButtonElement | null) {
    control.current = node;
  }

  const controlProps = {
    id,
    ref: setControl,
    role: "combobox",
    "aria-label": label,
    "aria-expanded": expanded,
    "aria-controls": expanded ? listId : undefined,
    "aria-activedescendant": expanded && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined,
    "aria-required": required,
    disabled,
    onKeyDown: keyDown,
    className: styles.control,
  };
  const selectedLabel = selected?.label ?? (value || label);

  return <span ref={root} className={[styles.root, className].filter(Boolean).join(" ")} data-dropdown="" data-disabled={disabled}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) close();
    }}>
    {selected?.flag && (!searchable || !expanded) ? <span className={styles.flag} role="img" aria-label={`${selected.label}旗帜`}>{selected.flag}</span> : null}
    {searchable ? <input {...controlProps} aria-autocomplete="list" autoComplete="off" placeholder={label}
      value={expanded ? query : selectedLabel}
      onFocus={event => event.currentTarget.select()} onClick={openMenu}
      onChange={event => {
        setQuery(event.target.value);
        onSearch?.(event.target.value);
        setActiveValue(null);
        setOpen(true);
      }} />
      : <button {...controlProps} type="button" onClick={event => {
        event.currentTarget.focus();
        if (expanded) close();
        else openMenu();
      }}><span className={styles.value} data-stage-tone={selected?.tone} lang={selected?.lang}>{selectedLabel}</span></button>}
    <span className={styles.chevron} aria-hidden="true"><Icon name="chevron" size={14} /></span>
    {expanded ? <span ref={menu} id={listId} role="listbox" aria-label={label}
      aria-multiselectable={selectedValues ? true : undefined} popover="manual" className={styles.options}>
      {visibleOptions.length ? visibleOptions.map((option, index) => <span key={option.value} id={`${listId}-${index}`}
        role="option" aria-selected={selectedValues ? selectedValues.includes(option.value) : option.value === selected?.value}
        aria-disabled={option.disabled} data-active={index === activeIndex}
        lang={option.lang} data-stage-tone={option.tone} onMouseDown={event => event.preventDefault()} onClick={event => {
          event.preventDefault();
          choose(option);
        }}>
        {option.flag ? <span aria-hidden="true" className={styles.optionFlag}>{option.flag}</span> : null}{option.label}
        {selectedValues?.includes(option.value) ? <span aria-hidden="true"> ✓</span> : null}
      </span>) : <span className={styles.empty}>无匹配项</span>}
    </span> : null}
  </span>;
}
