import Image from "next/image";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { Icon } from "@/components/ui";
import type { TwinOverviewCounts } from "@/components/twin-detail-sections";
import type { DealDetail } from "@/lib/product-api/types";

import styles from "./twin-overview.module.css";

export type TwinPanel = "requirements" | "risks" | "compliance" | "evidence" | "actions" | "activity" | "counterparty" | "delivery";

export function getCounterparties(deal: DealDetail) {
  const buyer = deal.parties.find((party) => party.role === "buyer");
  return [
    ...(buyer ? [buyer] : []),
    ...deal.parties.filter((party) => party !== buyer && party.role !== "manufacturer"),
  ];
}

const circleConnections = [
  { node: "requirements", path: "M156 72Q156 119 218 125Q263 129 255 228" },
  { node: "risks", path: "M444 72Q444 119 382 125Q337 129 345 228" },
  { node: "compliance", path: "M156 207V257Q156 278 181 290" },
  { node: "evidence", path: "M444 207V257Q444 278 419 290" },
] as const;

function connectionPath(path: string, center: number) {
  return `${path}L300 ${center}`;
}

const signalInterval = 2.4;
const travelTime = 1.35;
const cycle = signalInterval * circleConnections.length;
const arrival = travelTime / cycle;
const orbRadius = 5;

function GraphConnections({ active, center }: { active: TwinPanel; center: number }) {
  return (
    <svg className={styles.lines} viewBox="0 0 600 450" preserveAspectRatio="none" aria-hidden="true">
      {circleConnections.map(({ node, path }) => (
        <g key={node} data-source={node} data-active={active === node}>
          <path d={connectionPath(path, center)} />
        </g>
      ))}
      <g data-source="counterparty" data-active={active === "counterparty"}>
        <path d={`M160 ${center}H300`} />
      </g>
    </svg>
  );
}

function TravelingSignals({ mascotRef, center }: { mascotRef: RefObject<HTMLSpanElement | null>; center: number }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [rim, setRim] = useState<{ rx: number; ry: number; stops: number[] }>();
  const glowTiming = { begin: `${travelTime}s`, dur: `${signalInterval}s`, repeatCount: "indefinite" };

  useLayoutEffect(() => {
    const svg = svgRef.current;
    const mascot = mascotRef.current;
    if (!svg || !mascot) return;
    const paths = Array.from(svg.querySelectorAll<SVGPathElement>("defs path"));
    const measure = () => {
      const { width, height } = svg.getBoundingClientRect();
      if (!width || !height) return;
      const scaleX = width / 600;
      const scaleY = height / 450;
      const radius = mascot.getBoundingClientRect().width / 2;
      const stops = paths.map((path) => {
        const length = path.getTotalLength();
        let start = 0;
        let end = length;
        // Find the first contact in screen pixels, accounting for the stretched SVG.
        for (let step = 0; step < 16; step += 1) {
          const midpoint = (start + end) / 2;
          const point = path.getPointAtLength(midpoint);
          const dx = (point.x - 300) * scaleX;
          const dy = (point.y - center) * scaleY;
          const distance = Math.hypot(dx, dy);
          const reach = orbRadius * Math.hypot(dx * scaleX, dy * scaleY) / distance;
          if (distance > radius + reach) start = midpoint;
          else end = midpoint;
        }
        return start / length;
      });
      setRim({ rx: radius / scaleX, ry: radius / scaleY, stops });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    observer.observe(mascot);
    return () => observer.disconnect();
  }, [mascotRef, center]);

  return (
    <svg ref={svgRef} className={`${styles.lines} ${styles.signals}`} viewBox="0 0 600 450" preserveAspectRatio="none" aria-hidden="true">
      <defs>{circleConnections.map(({ node, path }) => <path key={node} d={connectionPath(path, center)} />)}</defs>
      {rim && circleConnections.map(({ node, path }, index) => {
        const timing = { begin: `${index * signalInterval}s`, dur: `${cycle}s`, repeatCount: "indefinite" };
        return (
          <circle key={node} data-source={node} className={styles.signal} r={orbRadius} opacity="0">
            <animateMotion {...timing} path={connectionPath(path, center)} keyPoints={`0;${rim.stops[index]};${rim.stops[index]}`} keyTimes={`0;${arrival};1`} calcMode="linear" />
            <animate {...timing} attributeName="opacity" values="1;0;0" keyTimes={`0;${arrival};1`} calcMode="discrete" />
          </circle>
        );
      })}
      {rim ? <>
        <ellipse className={styles.arrival} data-mascot-glow cx="300" cy={center} rx={rim.rx} ry={rim.ry} opacity="0">
          <animate {...glowTiming} attributeName="opacity" values="1;.64;0;0" keyTimes="0;.07;.31;1" />
        </ellipse>
        <ellipse className={styles.arrivalRipple} cx="300" cy={center} rx={rim.rx} ry={rim.ry} opacity="0">
          <animate {...glowTiming} attributeName="rx" values={`${rim.rx};${rim.rx * 1.3};${rim.rx * 1.3}`} keyTimes="0;.31;1" />
          <animate {...glowTiming} attributeName="ry" values={`${rim.ry};${rim.ry * 1.3};${rim.ry * 1.3}`} keyTimes="0;.31;1" />
          <animate {...glowTiming} attributeName="opacity" values=".72;0;0" keyTimes="0;.31;1" />
        </ellipse>
      </> : null}
    </svg>
  );
}

type TwinOverviewProps = {
  deal: DealDetail;
  selected: TwinPanel;
  ongoing: boolean;
  counts: TwinOverviewCounts;
  onSelect: (section: TwinPanel) => void;
  panelRef: RefObject<HTMLElement | null>;
  children: ReactNode;
};

export function TwinOverview({ deal, selected, ongoing, counts, onSelect, panelRef, children }: TwinOverviewProps) {
  const mascotRef = useRef<HTMLSpanElement>(null);
  const center = ongoing ? 391 : 369;
  const counterparty = getCounterparties(deal)[0];
  const partySummary = counterparty?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认";
  const market = deal.opportunity?.market;
  const marketName = market && /^[A-Z]{2}$/.test(market) ? new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(market) : market;
  const role = { buyer: "买方", distributor: "经销伙伴", partner: "合作伙伴", counterparty: "交易方" }[counterparty?.role ?? ""] ?? "交易方";
  const mascot = <span ref={mascotRef} className={styles.mascotOrb}>
    <Image src={ongoing ? "/artwork/liu-kanshan-clipboard.webp" : "/artwork/liu-kanshan-laptop.webp"} alt="" width={230} height={220} unoptimized preload />
  </span>;
  const pending = (count: number) => count ? `${count} 项待确认` : "暂无待确认";
  const nodes = [
    { id: "requirements", icon: "target", label: "产品适配", accessibleLabel: "查看产品适配判断", count: pending(counts.pendingRequirements), warn: counts.pendingRequirements > 0 },
    { id: "risks", icon: "shield", label: "风险", accessibleLabel: "查看风险", count: pending(counts.pendingRisks), warn: counts.pendingRisks > 0 },
    { id: "compliance", icon: "file", label: "合规", accessibleLabel: "查看合规", count: pending(counts.pendingCompliance), warn: counts.pendingCompliance > 0 },
    { id: "evidence", icon: "layers", label: "证据", accessibleLabel: "查看证据", count: `${counts.sources} 个来源`, warn: false },
  ] as const;

  return (
    <div className={styles.scene}>
      <div className={styles.graph} data-ongoing={ongoing} role="group" aria-label="商机分身关联图">
        <GraphConnections active={selected} center={center} />
        {ongoing ? <span className={styles.accepted}>买方已接受</span> : null}
        {nodes.map((node) => (
          <button
            key={node.id}
            type="button"
            data-node={node.id}
            className={styles.node}
            aria-label={node.accessibleLabel}
            aria-pressed={selected === node.id}
            aria-controls="twin-inspector"
            onClick={() => onSelect(node.id)}
          >
            <Icon name={node.icon} size={23} />
            <span className={styles.nodeLabel}>{node.label}</span>
            <span className={styles.nodeBadge} data-warn={node.warn}>
              {node.count}
            </span>
          </button>
        ))}

        {ongoing ? <button
          type="button"
          className={styles.mascot}
          aria-label="查看交付时间线"
          aria-pressed={selected === "delivery"}
          aria-controls="twin-inspector"
          onClick={() => onSelect("delivery")}
        >
          {mascot}
          <span className={styles.mascotLabel}>履约中</span>
        </button> : <div className={styles.mascot} aria-hidden="true">{mascot}</div>}
        <TravelingSignals mascotRef={mascotRef} center={center} />

        <button
          type="button"
          className={styles.buyer}
          aria-label="查看交易方资料"
          aria-pressed={selected === "counterparty"}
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
