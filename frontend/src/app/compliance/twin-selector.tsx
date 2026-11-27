"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type SyntheticEvent } from "react";

import { Icon } from "@/components/ui";
import {
  ApiError,
  apiReadKey,
  invalidateApiRead,
  peekApiRead,
  productApi,
} from "@/lib/product-api/client";
import type { DealListItem } from "@/lib/product-api/types";
import type { ComplianceLibraryItem, ComplianceOption } from "@/lib/product-api/compliance-types";
import { useApiReadVersion } from "@/lib/use-api-read-version";
import { shortRecordId } from "@/lib/display-format";

import styles from "./twin-selector.module.css";

const PAGE_SIZE = 10;

type TwinOption = ComplianceOption;
const EMPTY_OPTIONS: readonly TwinOption[] = [];

function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "Twin 列表暂时无法读取，请重试。";
}

function mergeOptions(...groups: Array<readonly TwinOption[]>) {
  const options = new Map<string, TwinOption>();
  for (const group of groups) {
    for (const option of group) {
      if (!options.has(option.id)) options.set(option.id, option);
    }
  }
  return [...options.values()];
}

function dealOption(item: DealListItem): TwinOption {
  return { id: item.id, label: item.title };
}

export function TwinSelector({
  selectedIds,
  selectedOptions = EMPTY_OPTIONS,
  onChange,
  deferInitialSearch = false,
  disabled = false,
  autoFocus = false,
}: {
  selectedIds: string[];
  selectedOptions?: readonly TwinOption[];
  onChange: (ids: string[]) => void;
  deferInitialSearch?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const inputId = useId();
  const requestRef = useRef(0);
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [hasSearched, setHasSearched] = useState(!deferInitialSearch);
  const [retry, setRetry] = useState(0);
  const [knownOptions, setKnownOptions] = useState<TwinOption[]>(() => [...selectedOptions]);
  const [resultState, setResultState] = useState<{ key: string; items: DealListItem[]; nextCursor: string | null } | null>(null);
  const [loading, setLoading] = useState(() => !deferInitialSearch);
  const [error, setError] = useState<string | null>(null);

  const listArgs = useMemo(() => ({
    q: submittedQuery || undefined,
    cursor,
    limit: PAGE_SIZE,
  }), [cursor, submittedQuery]);
  const listKey = useMemo(() => apiReadKey("listDeals", [listArgs]), [listArgs]);
  const initialPage = peekApiRead("listDeals", listArgs);
  const listReadVersion = useApiReadVersion("listDeals", [listArgs]);
  const currentPage = resultState?.key === listKey
    ? resultState
    : initialPage
      ? { key: listKey, items: initialPage.items, nextCursor: initialPage.next_cursor }
      : null;
  const currentOptions = useMemo(() => (currentPage?.items ?? []).map(dealOption), [currentPage?.items]);
  const availableOptions = useMemo(
    () => mergeOptions(selectedOptions, knownOptions, currentOptions),
    [currentOptions, knownOptions, selectedOptions],
  );
  const optionLabelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const option of availableOptions) counts.set(option.label, (counts.get(option.label) ?? 0) + 1);
    return counts;
  }, [availableOptions]);
  const displayOptionLabel = (option: TwinOption) => (optionLabelCounts.get(option.label) ?? 0) > 1
    ? `${option.label} · ${shortRecordId(option.id)}`
    : option.label;
  const selectedLabels = selectedIds
    .map((id) => availableOptions.find((option) => option.id === id) ?? { id, label: id });

  useEffect(() => {
    if (!hasSearched) {
      return;
    }
    let cancelled = false;
    const requestId = ++requestRef.current;
    productApi.listDeals(listArgs).then((result) => {
      if (cancelled || requestId !== requestRef.current) return;
      setResultState({ key: listKey, items: result.items, nextCursor: result.next_cursor });
      setKnownOptions((current) => mergeOptions(current, result.items.map(dealOption)));
      setLoading(false);
      setError(null);
    }).catch((reason: unknown) => {
      if (cancelled || requestId !== requestRef.current) return;
      setLoading(false);
      setError(errorMessage(reason));
    });
    return () => {
      cancelled = true;
    };
  }, [hasSearched, listArgs, listKey, listReadVersion, retry]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setSubmittedQuery(query.trim().slice(0, 200));
    setCursor(undefined);
    setHasSearched(true);
    setRetry((value) => value + 1);
  }

  function toggleOption(id: string) {
    if (disabled) return;
    onChange(selectedIds.includes(id) ? selectedIds.filter((selectedId) => selectedId !== id) : [...selectedIds, id]);
  }

  function removeSelected(id: string) {
    if (disabled) return;
    onChange(selectedIds.filter((selectedId) => selectedId !== id));
  }

  function retrySearch() {
    invalidateApiRead("listDeals", listArgs);
    setLoading(true);
    setError(null);
    setRetry((value) => value + 1);
  }

  return <div className={styles.selector}>
    <div className={styles.selectedHeading}>
      <span>已关联 Twin</span>
      {selectedLabels.length ? <span className={styles.selectedCount}>{selectedLabels.length}</span> : null}
    </div>
    {selectedLabels.length ? (
      <div className={styles.selectedList} aria-label="已关联 Twin">
        {selectedLabels.map((option) => <span className={styles.selectedPill} key={option.id}>
          <span>{displayOptionLabel(option)}</span>
          <button type="button" aria-label={`移除 Twin ${displayOptionLabel(option)}`} onClick={() => removeSelected(option.id)} disabled={disabled}><Icon name="close" size={12} /></button>
        </span>)}
      </div>
    ) : <p className={styles.generalNote}>团队参考（未关联 Twin）</p>}

    <form className={styles.searchForm} onSubmit={submitSearch}>
      <label className={styles.search} htmlFor={inputId}>
        <Icon name="search" size={15} />
        <span className="sr-only">搜索关联Twin</span>
        <input
          id={inputId}
          type="search"
          value={query}
          maxLength={200}
          placeholder="搜索 Twin"
          aria-label="搜索关联Twin"
          autoFocus={autoFocus}
          onChange={(event) => setQuery(event.target.value)}
          disabled={disabled}
        />
      </label>
      <button type="submit" className={styles.searchButton} disabled={disabled}>搜索 Twin</button>
    </form>

    <div className={styles.options} aria-live="polite" aria-busy={loading}>
      {!hasSearched ? <p className={styles.prompt}>输入名称后搜索可关联的 Twin。</p> : loading && !currentPage ? <p className={styles.loading} role="status">正在读取 Twin…</p> : error && !currentPage ? <div className={styles.error} role="alert"><span>{error}</span><button type="button" onClick={retrySearch}>重试</button></div> : currentPage?.items.length ? currentPage.items.map((item) => {
        const option = dealOption(item);
        const checked = selectedIds.includes(option.id);
        return <label className={styles.option} key={option.id}>
          <input type="checkbox" aria-label={`选择 Twin ${displayOptionLabel(option)}`} checked={checked} onChange={() => toggleOption(option.id)} disabled={disabled} />
          <span>{displayOptionLabel(option)}</span>
        </label>;
      }) : hasSearched && currentPage ? <p className={styles.prompt}>没有匹配的 Twin。</p> : null}
    </div>
    {currentPage?.nextCursor ? <button type="button" className={styles.loadMore} onClick={() => { setLoading(true); setCursor(currentPage.nextCursor ?? undefined); }} disabled={disabled || loading}>继续查找更多 Twin</button> : null}
  </div>;
}

export function TwinLinkDialog({
  item,
  onClose,
  onSaved,
}: {
  item: ComplianceLibraryItem;
  onClose: () => void;
  onSaved?: (item: ComplianceLibraryItem) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const suppressCloseRef = useRef(false);
  const closeFinishedRef = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const [selectedIds, setSelectedIds] = useState(() => item.twins.map((twin) => twin.id));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (!dialog) return;
    suppressCloseRef.current = false;
    closeFinishedRef.current = false;
    if (!dialog.open) dialog.showModal();
    return () => {
      suppressCloseRef.current = true;
      if (dialog.open) dialog.close();
    };
  }, []);

  function finishClose() {
    if (closeFinishedRef.current) return;
    closeFinishedRef.current = true;
    const returnFocus = returnFocusRef.current;
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
    onCloseRef.current();
  }

  function closeDialog() {
    const dialog = dialogRef.current;
    if (dialog?.open) dialog.close();
    else finishClose();
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    closeDialog();
  }

  async function saveLinks() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await productApi.updateComplianceLinks(item.id, selectedIds);
      onSaved?.(saved.item);
      closeDialog();
    } catch (reason: unknown) {
      setSaving(false);
      setError(errorMessage(reason));
    }
  }

  return <dialog
    ref={dialogRef}
    className={styles.dialog}
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    onCancel={handleCancel}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDialog();
      }
    }}
    onClose={(event) => { if (suppressCloseRef.current || event.currentTarget.open) return; finishClose(); }}
    onMouseDown={(event) => { if (event.target === event.currentTarget) closeDialog(); }}
  >
    <div className={styles.dialogFrame}>
      <header className={styles.dialogHeader}>
        <div>
          <p className={styles.eyebrow}>团队资料</p>
          <h2 id={titleId}>管理关联Twin</h2>
          <p id={descriptionId} className={styles.subtitle}>选择关联的 Twin；清空后保留为团队参考。</p>
        </div>
        <button type="button" className={styles.closeButton} onClick={closeDialog} aria-label="关闭管理关联Twin"><Icon name="close" size={19} /></button>
      </header>
      <div className={styles.dialogBody}>
        <p className={styles.documentTitle}>{item.title}</p>
        <TwinSelector
          selectedIds={selectedIds}
          selectedOptions={item.twins}
          onChange={setSelectedIds}
          autoFocus
          disabled={saving}
        />
        {error ? <p className={styles.dialogError} role="alert">{error}</p> : null}
      </div>
      <footer className={styles.dialogFooter}>
        <button type="button" className={styles.quietButton} onClick={closeDialog} disabled={saving}>取消</button>
        <button type="button" className={styles.primaryButton} onClick={() => void saveLinks()} disabled={saving}>{saving ? "保存中…" : "保存关联"}</button>
      </footer>
    </div>
  </dialog>;
}
