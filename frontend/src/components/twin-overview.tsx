import Image from "next/image";
import type { ReactNode, RefObject } from "react";

import mascot from "@/assets/liu-kanshan-laptop.webp";
import { Icon } from "@/components/ui";
import type { DealDetail } from "@/lib/product-api/types";

import styles from "./twin-overview.module.css";

export type TwinPanel = "requirements" | "risks" | "evidence" | "actions" | "activity" | "recommendation" | "counterparty";

export function getCounterparties(deal: DealDetail) {
  const buyer = deal.parties.find((party) => party.role === "buyer");
  return [
    ...(buyer ? [buyer] : []),
    ...deal.parties.filter((party) => party !== buyer && party.role !== "manufacturer"),
  ];
}

function GraphConnections({ active }: { active: TwinPanel }) {
  return (
    <svg className={styles.lines} viewBox="0 0 1000 650" preserveAspectRatio="none" aria-hidden="true">
      <g className={styles.desktopLines}>
        <g data-active={active === "risks"}><path d="M410 126V216Q410 244 436 259L623 438" /><circle cx="499" cy="319" r="3" /></g>
        <g data-active={active === "requirements"}><path d="M623 126V438" /><circle cx="623" cy="266" r="3.5" /></g>
        <g data-active={active === "evidence"}><path d="M836 126V216Q836 244 810 259L623 438" /><circle cx="747" cy="319" r="3" /></g>
        <g data-active={active === "counterparty"}><path d="M415 438H623" /><circle cx="469" cy="438" r="3" /></g>
      </g>
      <g className={styles.mobileLines}>
        <g data-active={active === "risks"}><path d="M172 126V208Q172 236 204 263L500 360" /></g>
        <g data-active={active === "requirements"}><path d="M500 126V408" /></g>
        <g data-active={active === "evidence"}><path d="M828 126V208Q828 236 796 263L500 360" /></g>
      </g>
    </svg>
  );
}

type TwinOverviewProps = {
  deal: DealDetail;
  selected: TwinPanel;
  counts: { pendingRequirements: number; pendingFindings: number; sources: number };
  onSelect: (section: TwinPanel) => void;
  panelRef: RefObject<HTMLElement | null>;
  children: ReactNode;
};

export function TwinOverview({ deal, selected, counts, onSelect, panelRef, children }: TwinOverviewProps) {
  const counterparty = getCounterparties(deal)[0];
  const partySummary = counterparty?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认";
  const market = deal.opportunity?.market;
  const marketName = market && /^[A-Z]{2}$/.test(market) ? new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(market) : market;
  const role = { buyer: "买方", distributor: "经销伙伴", partner: "合作伙伴", counterparty: "交易方" }[counterparty?.role ?? ""] ?? "交易方";
  const activeNode = selected === "actions" || selected === "activity" ? "recommendation" : selected;
  const pending = (count: number) => count ? `${count} 项待确认` : "暂无待确认";
  const nodes = [
    { id: "risks", icon: "shield", label: "风险与判断", accessibleLabel: "查看风险与判断", count: pending(counts.pendingFindings), warn: counts.pendingFindings > 0 },
    { id: "requirements", icon: "target", label: "产品适配", accessibleLabel: "查看产品适配判断", count: pending(counts.pendingRequirements), warn: counts.pendingRequirements > 0 },
    { id: "evidence", icon: "layers", label: "证据", accessibleLabel: "查看证据", count: `${counts.sources} 个来源`, warn: false },
  ] as const;

  return (
    <div className={styles.scene}>
      <div className={styles.graph} role="group" aria-label="商机分身关联图">
        <GraphConnections active={activeNode} />
        {nodes.map((node) => (
          <button
            key={node.id}
            type="button"
            data-node={node.id}
            className={styles.node}
            aria-label={node.accessibleLabel}
            aria-pressed={activeNode === node.id}
            aria-controls="twin-inspector"
            onClick={() => onSelect(node.id)}
          >
            <Icon name={node.icon} size={23} />
            <span className={styles.nodeLabel}>{node.label}</span>
            <span className={styles.nodeBadge} data-warn={node.warn}>{node.count}</span>
          </button>
        ))}

        <button
          type="button"
          className={styles.mascot}
          aria-label="查看 AI 建议"
          aria-pressed={activeNode === "recommendation"}
          aria-controls="twin-inspector"
          onClick={() => onSelect("recommendation")}
        >
          <span className={styles.mascotOrb}>
            <Image src={mascot} alt="" sizes="(max-width: 960px) 150px, 220px" preload />
          </span>
          <span className={styles.mascotLabel}>查看 AI 建议</span>
        </button>

        <button
          type="button"
          className={styles.buyer}
          aria-label="查看交易方资料"
          aria-pressed={activeNode === "counterparty"}
          aria-controls="twin-inspector"
          onClick={() => onSelect("counterparty")}
        >
          <span className={styles.buyerMeta}>{role}{marketName ? ` · ${marketName}` : ""}</span>
          <strong>{partySummary}</strong>
          <span className={styles.buyerAction}>查看交易方资料 <Icon name="arrow" size={13} /></span>
        </button>
      </div>

      <section
        ref={panelRef}
        id="twin-inspector"
        className={styles.inspector}
        aria-label="所选商机详情"
        tabIndex={-1}
      >
        <div className={styles.inspectorContent} key={selected}>
          {children}
        </div>
      </section>
    </div>
  );
}
