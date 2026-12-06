"use client";

import Link from "next/link";

import { WorkspaceShell } from "@/components/app-shell";
import { DealProgress } from "@/components/deal-progress";
import { getDetailNextStep } from "@/lib/deal-presentation";
import { getTimelinePreviewFixture, type TimelinePreviewScenario } from "@/lib/timeline-preview-fixtures";

import styles from "./twin-detail-workspace.module.css";

export function TimelinePreview({ scenario }: { scenario: TimelinePreviewScenario }) {
  const fixture = getTimelinePreviewFixture(scenario);
  const nextStep = getDetailNextStep(fixture.deal, fixture.delivery, fixture.order);
  const labelStyle = {
    margin: "0 0 12px",
    color: "rgb(167 243 208 / .8)",
    fontSize: "11px",
    fontWeight: 600,
    letterSpacing: ".12em",
    textTransform: "uppercase" as const,
  };
  const linkStyle = {
    color: "rgb(125 211 252 / .9)",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
  };

  return <WorkspaceShell active="/twins" variant="twin-detail">
    <div className={styles.page}>
      <div className={styles.toolbar}>
        <Link href="/twins" prefetch={false} className={styles.back}>← 全部商机</Link>
        <span style={labelStyle}>LOCAL FIXTURE · {scenario}</span>
      </div>
      <header className={styles.heading}>
        <h1>{fixture.deal.title}</h1>
        <div className={styles.meta}><span className={styles.stage}>{scenario === "branches" ? "履约中" : "准备报价"}</span></div>
      </header>
      <nav className={styles.detailNav} aria-label="商机详情">
        <button type="button">概览</button>
        <button type="button">报价与交付</button>
        <button type="button" aria-current="page">商机进展</button>
      </nav>
      <div className={styles.tabContent}>
        <p style={{ margin: "0 0 14px", color: "rgb(148 163 184 / .82)", fontSize: "12px" }}>
          本地静态数据 · <Link href="/dev/timeline-preview?scenario=single" prefetch={false} style={linkStyle} aria-current={scenario === "single" ? "page" : undefined}>单线时间线</Link>
          <span aria-hidden="true"> · </span>
          <Link href="/dev/timeline-preview?scenario=branches" prefetch={false} style={linkStyle} aria-current={scenario === "branches" ? "page" : undefined}>分支方案</Link>
        </p>
        <DealProgress
          deal={fixture.deal}
          items={fixture.items}
          loading={false}
          error={null}
          hasMore={false}
          nextStep={nextStep}
          delivery={fixture.delivery}
          order={fixture.order}
          onRetry={() => undefined}
          onLoadMore={() => undefined}
          onEvidence={() => undefined}
          onOpenContext={() => undefined}
        />
      </div>
    </div>
  </WorkspaceShell>;
}
