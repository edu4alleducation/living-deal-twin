"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";

import { TwinDog } from "@/components/twin-dog";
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

type WorkflowState = "complete" | "current" | "pending" | "unknown";

const workflowLabels = ["询盘", "核验", "报价", "验收"] as const;
const workflowStateLabels: Record<WorkflowState, string> = {
  complete: "已完成",
  current: "进行中",
  pending: "待开始",
  unknown: "未知",
};
const workflowStateClasses: Record<WorkflowState, string> = {
  complete: styles.stepComplete,
  current: styles.stepCurrent,
  pending: styles.stepPending,
  unknown: styles.stepUnknown,
};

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

function WorkflowSteps({ steps }: { steps: HomeAttention["steps"] }) {
  return (
    <div className={styles.workflow} aria-label="询盘、核验、报价、验收流程">
      {workflowLabels.map((label, index) => {
        const state = (steps[index] ?? "unknown") as WorkflowState;
        return (
          <span key={label} className={`${styles.workflowStep} ${workflowStateClasses[state]}`}>
            <span className={styles.stepDot} aria-hidden="true" />
            <span className={styles.workflowLabel}>{label}</span>
            <span className={styles.srOnly}>{workflowStateLabels[state]}</span>
          </span>
        );
      })}
    </div>
  );
}

function AttentionRow({ item }: { item: HomeAttention }) {
  const company = present(item.company);
  const model = present(item.model);
  const models = model.split(" / ").filter(Boolean);
  const modelLabel = models.length > 1 ? `${models[0]} +${models.length - 1}` : model;
  const title = present(item.title);
  const action = present(item.action);
  const status = present(item.label);
  let identity = title || company;
  for (const sku of model.split(" / ").filter(Boolean)) {
    if (identity.endsWith(` · ${sku}`)) identity = identity.slice(0, -sku.length - 3).trim();
    if (identity.startsWith(`${sku} · `)) identity = identity.slice(sku.length + 3).trim();
  }
  const issue = action || company;
  const statusClass = /重排|挂起/.test(status) ? styles.attentionStatusWarn : styles.attentionStatusBlue;
  const fullIdentity = [identity, company !== identity ? company : "", model, status].filter(Boolean).join(" · ");
  return (
    <Link href={`/twins/${item.id}`} className={styles.attentionRow} aria-label={[fullIdentity, issue].filter(Boolean).join("，")}>
      <span className={styles.attentionCopy}>
        <span className={styles.attentionIdentity} title={fullIdentity || undefined}>
          {identity ? <strong title={fullIdentity}>{identity}</strong> : null}
          {model ? <span className={styles.attentionModel} title={model}>{modelLabel}</span> : null}
          {status ? <span className={`${styles.attentionStatus} ${statusClass}`}>{status}</span> : null}
        </span>
        {issue ? <span className={styles.attentionAction} title={issue}>{issue}</span> : null}
      </span>
      <WorkflowSteps steps={item.steps} />
      <span className={styles.rowArrow}><Icon name="arrow" size={14} /></span>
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
          <h2 id="home-attention-heading">需要你关注</h2>
        </Link>
      </div>
      <div className={styles.workflowLegend} aria-hidden="true">
        {workflowLabels.map(label => <span key={label}>{label}</span>)}
      </div>
      {error ? <SectionError section="需要你关注" message={error} onRetry={retry} /> : null}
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
      <span>{day.weekday}</span>
      <strong>{dateLabel}</strong>
      {day.hasDelivery ? <span className={styles.deliveryDot} role="img" aria-label="有排程" /> : null}
    </button>
  );
}

function DeliveryRow({ item }: { item: HomeDelivery }) {
  const kindLabel = item.kind === "freight" ? "计划发运" : "验收";
  const date = item.dateKey.slice(5).replace("-", "/");
  const time = present(item.timeLabel) || date;
  const model = present(item.model);
  const status = present(item.status);
  const linkLabel = [date, time, item.title, model, kindLabel, status].filter(Boolean).join("，");
  return (
    <Link href="/schedule" className={styles.deliveryRow} aria-label={linkLabel}>
      <time dateTime={item.sortAt || item.dateKey} className={styles.deliveryDate}>
        {date ? <span>{date}</span> : null}
        {time ? <span>{time}</span> : null}
      </time>
      <span className={styles.deliveryCopy}>
        <span className={styles.deliveryTitleLine}><strong>{item.title}</strong></span>
        {model ? <span className={styles.deliveryMeta}>{model}</span> : null}
      </span>
      {status ? <span className={styles.deliveryStatus} title={status}>{status}</span> : <span aria-hidden="true" />}
    </Link>
  );
}

function ScheduleSection({ overview, loading, error, retry }: { overview: HomeOverview | null; loading: boolean; error?: string; retry: () => void }) {
  const days = overview?.days ?? [];
  const deliveries = overview?.deliveries ?? [];
  const [requestedDay, setSelectedDayKey] = useState<string | null>(null);
  const scheduledDay = days.find(day => deliveries.some(item => item.dateKey === day.key));
  const selectedDay = days.find(day => day.key === requestedDay) ?? scheduledDay ?? days.find(day => day.today) ?? days[0];
  const selectedDayKey = selectedDay?.key ?? null;
  const selectedDeliveries = deliveries.filter(item => item.dateKey === selectedDayKey)
    .sort((left, right) => Date.parse(left.sortAt) - Date.parse(right.sortAt));

  return (
    <section className={`${styles.panel} ${styles.schedulePanel}`} aria-labelledby="home-schedule-heading" aria-busy={loading}>
      <div className={styles.panelHeader}>
        <Link href="/schedule" className={styles.panelHeadingLink} aria-label="查看本周排程"><Icon name="calendar" size={17} /><h2 id="home-schedule-heading">交付排程</h2></Link>
      </div>
      <p className={styles.panelScope}><span>{overview?.weekLabel ?? (loading ? "正在读取本周" : "本周日期暂不可用")}</span><span>北京时间</span></p>
      {error ? <SectionError section="交付排程" message={error} onRetry={retry} /> : null}
      {loading && !overview ? <LoadingRows count={4} /> : days.length ? (
        <>
          <div className={styles.weekStrip} aria-label="滚动七日排程">
            {days.map(day => <WeekDay key={day.key} day={day} selected={day.key === selectedDayKey} onSelect={() => setSelectedDayKey(day.key)} />)}
          </div>
          <div className={styles.deliveryList}>
            {selectedDeliveries.length ? selectedDeliveries.map(item => <DeliveryRow key={item.id} item={item} />) : (
              <EmptyMessage>{selectedDay ? `${selectedDay.dateLabel || selectedDay.day} 暂无排程` : "本周暂无排程"}</EmptyMessage>
            )}
          </div>
        </>
      ) : error ? null : <EmptyMessage>本周暂无排程</EmptyMessage>}
    </section>
  );
}

function ChangeRow({ item, onOpen }: { item: HomeChange; onOpen: (item: HomeChange, trigger: HTMLButtonElement) => void }) {
  const subtitle = present(item.subtitle);
  const actor = present(item.actorLabel) || present(item.actor);
  const time = present(item.timeLabel) || present(item.occurredAt);
  return (
    <button type="button" className={styles.changeRow} onClick={(event) => onOpen(item, event.currentTarget)} aria-haspopup="dialog">
      <time dateTime={item.occurredAt} className={styles.changeTime}>{time}</time>
      <span className={styles.changeMarker} aria-hidden="true" />
      <span className={styles.changeCopy}>
        <strong>{item.title}</strong>
        {subtitle ? <span>{subtitle}</span> : null}
      </span>
      {actor ? <span className={styles.changeActor} title={actor}>{actor}</span> : null}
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
  const marketLabel = code.toLowerCase() === "unknown" ? "未知市场" : present(label) || code;
  const safePercent = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  const percentage = Number.isFinite(percent) ? `${percent}%` : "—";
  return (
    <li className={styles.marketRow} title={`${marketLabel}：${count} 笔，${percentage}`}>
      <span className={styles.marketLabel}>{marketLabel}</span>
      <span className={styles.marketBar} aria-hidden="true"><span style={{ width: `${safePercent}%` }} /></span>
      <span className={styles.marketValue}>{percentage}</span>
      <span className={styles.srOnly}>{count} 笔</span>
    </li>
  );
}

function ComplianceSection({ overview, loading, marketsLoading, error, retry }: { overview: HomeOverview | null; loading: boolean; marketsLoading: boolean; error?: string; retry: () => void }) {
  const distribution = overview?.marketDistribution ?? [];
  const total = error ? 0 : distribution.reduce((sum, market) => sum + (Number.isFinite(market.count) ? Math.max(0, market.count) : 0), 0);
  return (
    <section className={`${styles.panel} ${styles.compliancePanel}`} aria-labelledby="home-compliance-heading" aria-busy={loading || marketsLoading}>
      <div className={styles.panelHeader}>
        <div className={styles.panelHeadingLabel}><Icon name="globe" size={17} /><h2 id="home-compliance-heading">全球合规</h2></div>
      </div>
      {error ? <SectionError section="全球合规" message={error} onRetry={retry} /> : null}
      {loading && !overview ? <LoadingRows count={3} /> : (
        <Link href="/compliance" className={styles.complianceCard} aria-label="查看全球合规">
          <div className={styles.complianceArt}>
            <Image src="/artwork/home-compliance-globe-480.webp" alt="" fill sizes="150px" />
          </div>
          <div className={styles.complianceDistribution}>
            <div className={styles.complianceSummary}>{marketsLoading ? "正在读取市场分布" : error ? "未归档商机分布暂不可用" : `未归档商机分布 · ${total} 笔`}</div>
            {marketsLoading ? <LoadingRows count={3} /> : error ? <EmptyMessage>市场分布暂不可用</EmptyMessage> : distribution.length ? (
              <ul className={styles.marketList}>
                {distribution.map((market, index) => <MarketBar key={`${market.code}-${index}`} {...market} />)}
              </ul>
            ) : <EmptyMessage>暂无市场分布</EmptyMessage>}
          </div>
        </Link>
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
        <h1 className={styles.greeting}><span className={styles.srOnly}>工作概览 · </span>{overview?.greeting ?? "你好"}</h1>
        <Link href="/" className={styles.wordmark} aria-label="知球首页">
          <Image src="/artwork/navbar-dog-front-144.webp" width={38} height={38} alt="" unoptimized />
          <span>知球</span>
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
