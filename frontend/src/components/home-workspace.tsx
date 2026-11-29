"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";

import { TwinDog } from "@/components/twin-dog";
import { RegionLabel } from "@/components/region-label";
import { Button, Icon } from "@/components/ui";
import {
  useHomeOverview,
  type HomeAttention,
  type HomeChange,
  type HomeDay,
  type HomeDelivery,
  type HomeOverview,
} from "@/lib/home-overview";

import styles from "./home-workspace.module.css";

function present(value: string | null | undefined) {
  return value?.trim() ?? "";
}

function SectionError({ section, message, onRetry }: { section: string; message: string; onRetry: () => void }) {
  return (
    <div className={styles.sectionError} role="alert">
      <span className={styles.errorCopy}><Icon name="warning" size={15} />{message}</span>
      <Button type="button" tone="quiet" className={styles.retryButton} onClick={onRetry} aria-label={`重试${section}`}>
        <Icon name="refresh" size={13} />重试
      </Button>
    </div>
  );
}

function LoadingRows({ count = 3 }: { count?: number }) {
  return (
    <div className={styles.loadingRows} aria-label="正在加载" aria-busy="true" role="status">
      {Array.from({ length: count }, (_, index) => <span key={index} className={styles.loadingRow} />)}
    </div>
  );
}

function EmptyMessage({ children }: { children: string }) {
  return <p className={styles.emptyMessage}>{children}</p>;
}

function AttentionRow({ item }: { item: HomeAttention }) {
  const company = present(item.company);
  const model = present(item.model);
  const title = present(item.title);
  const action = present(item.action);
  const status = present(item.label);
  const identity = title || company;
  const heading = [identity, identity === company ? model : ""].filter(Boolean).join(" · ");
  const statusClass = /重排|挂起/.test(status) ? styles.attentionStatusWarn : styles.attentionStatusBlue;
  return (
    <Link href={`/twins/${item.id}`} className={styles.attentionRow}>
      <span className={styles.attentionIdentity}>
        <strong>{heading}</strong>
        {status && <span className={`${styles.status} ${statusClass}`}>{status}</span>}
      </span>
      {action && <span className={styles.attentionAction}>{action}</span>}
    </Link>
  );
}

function AttentionSection({ overview, loading, error, retry }: { overview: HomeOverview | null; loading: boolean; error?: string; retry: () => void }) {
  const items = overview?.attention ?? [];
  return (
    <section className={`${styles.panel} ${styles.attentionPanel}`} aria-labelledby="home-attention-heading" aria-busy={loading}>
      <div className={styles.panelHeader}>
        <Link href="/twins" className={styles.panelHeadingLink}>
          <Icon name="target" size={17} />
          <h2 id="home-attention-heading">待处理</h2>
        </Link>
      </div>
      {error ? <SectionError section="待处理" message={error} onRetry={retry} /> : null}
      {loading ? <LoadingRows /> : items.length === 0 ? (error ? null : <EmptyMessage>暂无待处理事项</EmptyMessage>) : (
        <div className={styles.attentionList}>
          {items.map((item) => <AttentionRow key={item.id} item={item} />)}
        </div>
      )}
    </section>
  );
}

function WeekDay({ day, selected, onSelect }: { day: HomeDay; selected: boolean; onSelect: () => void }) {
  const dateLabel = present(day.dateLabel) || day.day;
  const label = `${day.weekday} ${dateLabel}${day.hasDelivery ? "，有排程" : ""}`;
  return (
    <button
      type="button"
      className={styles.weekDay}
      data-today={day.today || undefined}
      data-selected={selected || undefined}
      aria-current={day.today ? "date" : undefined}
      aria-pressed={selected}
      aria-label={label}
      onClick={onSelect}
    >
      <strong>{dateLabel}</strong>
      {day.hasDelivery ? <span className={styles.deliveryDot} role="img" aria-label="有排程" /> : null}
    </button>
  );
}

function DeliveryGroup({ items, showDealTitle }: { items: HomeDelivery[]; showDealTitle: boolean }) {
  const first = items[0];
  const sharedStatus = items.length > 1 && items.every(item => item.status === first.status) ? first.status : "";
  const statusClass = (status: string) => status === "待重排" ? styles.attentionStatusWarn : styles.attentionStatusBlue;
  return (
    <div className={styles.deliveryGroup}>
      <div className={styles.deliveryHeading}>
        <div>
          <strong>{first.buyer}</strong>
          {showDealTitle && <span>{first.dealTitle}</span>}
          {first.model && <span>{first.model}</span>}
        </div>
        {sharedStatus && <span className={`${styles.status} ${statusClass(sharedStatus)}`}>{sharedStatus}</span>}
      </div>
      {items.map(item => (
        <Link key={item.id} href="/schedule" className={styles.deliveryRow}
          aria-label={[item.timeLabel, item.title, item.status, item.kind === "freight" ? "计划发运" : "验收"].join("，")}>
          <time dateTime={item.sortAt}>{item.timeLabel}</time>
          <strong>{item.title}</strong>
          {!sharedStatus && <span className={`${styles.status} ${statusClass(item.status)}`}>{item.status}</span>}
        </Link>
      ))}
    </div>
  );
}

function ScheduleSection({ overview, loading, error, retry }: { overview: HomeOverview | null; loading: boolean; error?: string; retry: () => void }) {
  const days = overview?.days ?? [];
  const deliveries = overview?.deliveries ?? [];
  const [requestedDay, setSelectedDayKey] = useState<string | null>(null);
  const scheduledDay = days.find(day => deliveries.some(item => item.dateKey === day.key));
  const selectedDay = days.find(day => day.key === requestedDay) ?? scheduledDay ?? days.find(day => day.today) ?? days[0];
  const selectedDayKey = selectedDay?.key ?? null;
  const groups = new Map<string, HomeDelivery[]>();
  for (const item of deliveries) {
    if (item.dateKey !== selectedDayKey) continue;
    const group = groups.get(item.dealId);
    if (group) group.push(item);
    else groups.set(item.dealId, [item]);
  }
  const buyerCounts = new Map<string, number>();
  for (const [first] of groups.values()) buyerCounts.set(first.buyer, (buyerCounts.get(first.buyer) ?? 0) + 1);

  return (
    <section className={`${styles.panel} ${styles.schedulePanel}`} aria-labelledby="home-schedule-heading" aria-busy={loading}>
      <div className={styles.panelHeader}>
        <Link href="/schedule" className={styles.panelHeadingLink} aria-label="查看本周排程"><Icon name="calendar" size={17} /><h2 id="home-schedule-heading">交付排程</h2></Link>
        <span className={styles.timeZone}>北京时间</span>
      </div>
      {error ? <SectionError section="交付排程" message={error} onRetry={retry} /> : null}
      {loading && !overview ? <LoadingRows count={4} /> : days.length ? (
        <>
          <div className={styles.weekStrip} aria-label="滚动七日排程">
            {days.map(day => <WeekDay key={day.key} day={day} selected={day.key === selectedDayKey} onSelect={() => setSelectedDayKey(day.key)} />)}
          </div>
          <div className={styles.deliveryList}>
            {groups.size ? Array.from(groups, ([id, items]) => (
              <DeliveryGroup key={id} items={items} showDealTitle={(buyerCounts.get(items[0].buyer) ?? 0) > 1} />
            )) : (
              <EmptyMessage>{selectedDay ? `${selectedDay.dateLabel || selectedDay.day} 暂无排程` : "本周暂无排程"}</EmptyMessage>
            )}
          </div>
        </>
      ) : error ? null : <EmptyMessage>本周暂无排程</EmptyMessage>}
    </section>
  );
}

function ChangeRow({ item, onOpen }: { item: HomeChange; onOpen: (item: HomeChange, trigger: HTMLButtonElement) => void }) {
  return (
    <button type="button" className={styles.changeRow} onClick={(event) => onOpen(item, event.currentTarget)} aria-haspopup="dialog">
      <time dateTime={item.occurredAt}>{item.compactTimeLabel}</time>
      <strong title={item.subtitle}>{item.subtitle}</strong>
      <span title={item.title}>{item.title}</span>
    </button>
  );
}

function ChangesSection({ overview, loading, error, retry, onOpen }: { overview: HomeOverview | null; loading: boolean; error?: string; retry: () => void; onOpen: (item: HomeChange, trigger: HTMLButtonElement) => void }) {
  const items = overview?.changes ?? [];
  return (
    <section className={`${styles.panel} ${styles.changesPanel}`} aria-labelledby="home-changes-heading" aria-busy={loading}>
      <div className={styles.panelHeader}>
        <div className={styles.panelHeadingLabel}><Icon name="activity" size={17} /><h2 id="home-changes-heading">最新变化</h2></div>
      </div>
      <p className={styles.srOnly}>最近更新商机</p>
      {loading && items.length === 0 ? <LoadingRows /> : <>
        {error ? <SectionError section="最新变化" message={error} onRetry={retry} /> : null}
        {items.length ? <div className={styles.changesList}>{items.map(item => <ChangeRow key={item.id} item={item} onOpen={onOpen} />)}</div> : error ? null : <EmptyMessage>暂无变化</EmptyMessage>}
      </>}
    </section>
  );
}

function MarketBar({ code, label, count, percent }: { code: string; label: string; count: number; percent: number }) {
  return (
    <li className={styles.marketRow}>
      <span><RegionLabel value={code} label={label} /></span>
      <span className={styles.marketBar} aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>
      <span className={styles.marketValue}>{count} 笔</span>
    </li>
  );
}

function ComplianceSection({ overview, loading, marketsLoading, error, retry }: { overview: HomeOverview | null; loading: boolean; marketsLoading: boolean; error?: string; retry: () => void }) {
  const distribution = overview?.marketDistribution ?? [];
  return (
    <section className={`${styles.panel} ${styles.compliancePanel}`} aria-labelledby="home-compliance-heading" aria-busy={loading || marketsLoading}>
      <div className={styles.panelHeader}>
        <div className={styles.panelHeadingLabel}><Icon name="globe" size={17} /><h2 id="home-compliance-heading">市场分布</h2></div>
        <Link href="/compliance" className={styles.panelAction}><span>查看全球合规</span><span aria-hidden="true">↗</span></Link>
      </div>
      {error && <SectionError section="市场分布" message={error} onRetry={retry} />}
      {marketsLoading ? <LoadingRows /> : !error && (
        <div className={styles.complianceCard}>
          <div className={styles.complianceVisual}>
            <Link href="/compliance" className={styles.complianceArt} aria-label="打开全球合规地图">
              <Image src="/artwork/home-compliance-globe-480.webp" alt="" fill sizes="160px" />
            </Link>
            <span>{overview?.activeCount ?? 0} 笔未归档</span>
          </div>
          {distribution.length ? (
            <ul className={styles.marketList}>
              {distribution.map(market => <MarketBar key={market.code} {...market} />)}
            </ul>
          ) : <EmptyMessage>暂无市场分布</EmptyMessage>}
        </div>
      )}
    </section>
  );
}

export function HomeWorkspace() {
  const { overview, loading, changesLoading, errors, retry, attentionLoading, marketsLoading } = useHomeOverview();
  const [selectedChange, setSelectedChange] = useState<HomeChange | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dialogCloseRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const dialogTitleId = useId();
  const dialogSummaryId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!selectedChange || !dialog) return;
    if (!dialog.open) dialog.showModal();
    const focusFrame = window.requestAnimationFrame(() => dialogCloseRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(focusFrame);
      if (dialog.open) dialog.close();
    };
  }, [selectedChange]);

  function openChange(item: HomeChange, trigger: HTMLButtonElement) {
    returnFocusRef.current = trigger;
    setSelectedChange(item);
  }

  function closeChange() {
    if (dialogRef.current?.open) dialogRef.current.close();
    else setSelectedChange(null);
  }

  function handleDialogClose() {
    setSelectedChange(null);
    const returnFocus = returnFocusRef.current;
    if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
    returnFocusRef.current = null;
  }

  return (
    <div ref={pageRef} className={styles.page}>
      <header className={styles.masthead}>
        <Link href="/" className={styles.wordmark} aria-label="知球首页">
          <Image src="/artwork/navbar-dog-front-144.webp" width={38} height={38} alt="" unoptimized />
          <h1>知球</h1>
        </Link>
      </header>
      <div className={styles.grid}>
        <AttentionSection overview={overview} loading={attentionLoading} error={errors.deals ?? errors.attention} retry={retry} />
        <ScheduleSection overview={overview} loading={loading} error={errors.schedule} retry={retry} />
        <div className={styles.dogDock} data-home-dog>
          <div className={styles.dogHalo}>
            <TwinDog trackingAreaRef={pageRef} trackingMode="page" />
          </div>
        </div>
        <ChangesSection overview={overview} loading={changesLoading} error={errors.changes} retry={retry} onOpen={openChange} />
        <ComplianceSection overview={overview} loading={loading} marketsLoading={marketsLoading} error={errors.markets} retry={retry} />
      </div>

      <dialog
        ref={dialogRef}
        className={styles.dialog}
        aria-labelledby={dialogTitleId}
        aria-describedby={dialogSummaryId}
        onClose={handleDialogClose}
        onMouseDown={(event: MouseEvent<HTMLDialogElement>) => { if (event.target === event.currentTarget) closeChange(); }}
      >
        {selectedChange ? (
          <div className={styles.dialogFrame}>
            <header className={styles.dialogHeader}>
              <div>
                <p className={styles.dialogEyebrow}>{selectedChange.timeLabel || selectedChange.occurredAt}</p>
                <h2 id={dialogTitleId}>变化详情</h2>
              </div>
              <button ref={dialogCloseRef} type="button" className={styles.dialogClose} onClick={closeChange} aria-label="关闭变化详情"><Icon name="close" size={18} /></button>
            </header>
            <div className={styles.dialogBody}>
              <p id={dialogSummaryId} className={styles.dialogSummary}>{selectedChange.summary}</p>
              <dl className={styles.dialogMeta}>
                <div><dt>关联商机</dt><dd>{selectedChange.dealTitle}</dd></div>
                <div><dt>更新人</dt><dd>{selectedChange.actorLabel || selectedChange.actor}</dd></div>
                <div><dt>发生时间</dt><dd>{selectedChange.timeLabel || selectedChange.occurredAt}</dd></div>
              </dl>
              {selectedChange.details.length ? (
                <dl className={styles.detailList}>
                  {selectedChange.details.map(detail => <div key={`${detail.label}-${detail.value}`}><dt>{detail.label}</dt><dd>{detail.value}</dd></div>)}
                </dl>
              ) : null}
            </div>
            <footer className={styles.dialogFooter}><Button type="button" tone="quiet" onClick={closeChange}>关闭</Button></footer>
          </div>
        ) : null}
      </dialog>
    </div>
  );
}
