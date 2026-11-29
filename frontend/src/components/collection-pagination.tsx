"use client";

import { Icon } from "@/components/ui";
import styles from "./collection-pagination.module.css";

type CollectionPaginationProps = {
  pageIndex: number;
  pageCount: number;
  total: number | null;
  itemCount: number;
  loading: boolean;
  canPrevious: boolean;
  canNext: boolean;
  error?: string | null;
  onPrevious: () => void;
  onNext: () => void;
  onRetry?: () => void;
  label: string;
};

function rangeLabel(pageIndex: number, itemCount: number, total: number | null) {
  if (total === null) return "正在加载…";
  if (total === 0 || itemCount === 0) return `显示 0 条，共 ${total} 条`;
  const start = pageIndex * 10 + 1;
  const end = Math.min(start + itemCount - 1, total);
  return `显示 ${start}–${end} 条，共 ${total} 条`;
}

export function CollectionPagination({
  pageIndex,
  pageCount,
  total,
  itemCount,
  loading,
  canPrevious,
  canNext,
  error,
  onPrevious,
  onNext,
  onRetry,
  label,
}: CollectionPaginationProps) {
  const safePageCount = Math.max(pageCount, 1);
  const currentPage = Math.min(Math.max(pageIndex + 1, 1), safePageCount);

  return (
    <nav className={styles.pagination} aria-label={label} aria-busy={loading}>
      <p className={styles.summary} aria-live="polite">
        {rangeLabel(pageIndex, itemCount, total)}
      </p>
      {error ? (
        <div className={styles.error} role="alert">
          <span>{error}</span>
          {onRetry ? <button type="button" onClick={onRetry}>重试</button> : null}
        </div>
      ) : null}
      {safePageCount > 1 ? <div className={styles.controls}>
        <button
          type="button"
          className={styles.button}
          onClick={onPrevious}
          disabled={loading || !canPrevious}
          aria-label="上一页"
          title="上一页"
        >
          <span className={styles.previousIcon}>
            <Icon name="chevron" size={18} />
          </span>
        </button>
        <span className={styles.pageLabel} aria-live="polite">
          <span aria-hidden="true">{currentPage} / {safePageCount}</span>
          <span className="sr-only">第 {currentPage} 页，共 {safePageCount} 页</span>
        </span>
        <button
          type="button"
          className={styles.button}
          onClick={onNext}
          disabled={loading || !canNext}
          aria-label="下一页"
          title="下一页"
        >
          <Icon name="chevron" size={18} />
        </button>
      </div> : null}
    </nav>
  );
}
