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

const graphNodes = ["requirements", "risks", "compliance", "evidence"] as const;
type GraphGeometry = {
  connections: { node: typeof graphNodes[number]; path: string; x: number; y: number }[];
  cx: number;
  cy: number;
  rx: number;
  ry: number;
};

const signalInterval = 2.4;
const travelTime = 1.35;
const cycle = signalInterval * graphNodes.length;
const arrival = travelTime / cycle;
const orbRadius = 5;

function useGraphGeometry(graphRef: RefObject<HTMLDivElement | null>, mascotRef: RefObject<HTMLSpanElement | null>, ongoing: boolean) {
  const [geometry, setGeometry] = useState<GraphGeometry>();
  useLayoutEffect(() => {
    const graph = graphRef.current;
    const mascot = mascotRef.current;
    const svg = graph?.querySelector<SVGSVGElement>("[data-graph-lines]");
    if (!graph || !mascot || !svg) return;
    const cards = graphNodes.map(node => graph.querySelector<HTMLElement>(`[data-node="${node}"]`)!);
    const measure = () => {
      const bounds = svg.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const scaleX = bounds.width / 600;
      const scaleY = bounds.height / 450;
      const dog = mascot.getBoundingClientRect();
      const cx = (dog.left + dog.width / 2 - bounds.left) / scaleX;
      const cy = (dog.top + dog.height / 2 - bounds.top) / scaleY;
      const ports = cards.map(card => card.getBoundingClientRect());
      // Keep the shared trunk centered in the clear gap between the dog and cards.
      const busX = ((dog.right + ports[0].left) / 2 - bounds.left) / scaleX;
      const connections = ports.map((port, index) => {
        const x = (port.left - bounds.left) / scaleX;
        const y = (port.top + port.height / 2 - bounds.top) / scaleY;
        const direction = Math.sign(cy - y);
        const radius = Math.min(8 / scaleX, Math.abs(cy - y) / 2);
        return {
          node: graphNodes[index], x, y,
          path: `M${x} ${y}H${busX + radius}Q${busX} ${y} ${busX} ${y + direction * radius}V${cy - direction * radius}Q${busX} ${cy} ${busX - radius} ${cy}H${cx}`,
        };
      });
      setGeometry({ connections, cx, cy, rx: dog.width / 2 / scaleX, ry: dog.width / 2 / scaleY });
    };
    measure();
    const observer = new ResizeObserver(measure);
    [svg, mascot, ...cards].forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [graphRef, mascotRef, ongoing]);
  return geometry;
}

function GraphConnections({ active, geometry }: { active: TwinPanel; geometry?: GraphGeometry }) {
  const connections = geometry?.connections ?? [];
  return <>
    <svg data-graph-lines className={styles.lines} viewBox="0 0 600 450" preserveAspectRatio="none" aria-hidden="true">
      {[...connections.filter(item => item.node !== active), ...connections.filter(item => item.node === active)].map(({ node, path }) => (
        <g key={node} data-source={node} data-active={active === node}>
          <path d={path} />
        </g>
      ))}
    </svg>
    <svg data-graph-ports className={`${styles.lines} ${styles.ports}`} viewBox="0 0 600 450" preserveAspectRatio="none" aria-hidden="true">
      {connections.map(({ node, x, y }) => <g key={node} data-source={node} data-active={active === node}>
        <circle cx={x} cy={y} r="7" fill="currentColor" />
      </g>)}
    </svg>
  </>;
}

function TravelingSignals({ geometry }: { geometry?: GraphGeometry }) {
  if (!geometry) return null;
  const { connections, cx, cy, rx, ry } = geometry;
  const glowTiming = { begin: `${travelTime}s`, dur: `${signalInterval}s`, repeatCount: "indefinite" };
  return (
    <svg className={`${styles.lines} ${styles.signals}`} viewBox="0 0 600 450" preserveAspectRatio="none" aria-hidden="true">
      {connections.map(({ node, path }, index) => {
        const timing = { begin: `${index * signalInterval}s`, dur: `${cycle}s`, repeatCount: "indefinite" };
        return (
          <circle key={node} data-source={node} className={styles.signal} r={orbRadius} opacity="0">
            <animateMotion {...timing} path={path} keyPoints="0;1;1" keyTimes={`0;${arrival};1`} calcMode="linear" />
            <animate {...timing} attributeName="opacity" values="1;0;0" keyTimes={`0;${arrival};1`} calcMode="discrete" />
          </circle>
        );
      })}
      <ellipse className={styles.arrival} data-mascot-glow cx={cx} cy={cy} rx={rx} ry={ry} opacity="0">
        <animate {...glowTiming} attributeName="opacity" values="1;.64;0;0" keyTimes="0;.07;.31;1" />
      </ellipse>
      <ellipse className={styles.arrivalRipple} cx={cx} cy={cy} rx={rx} ry={ry} opacity="0">
        <animate {...glowTiming} attributeName="rx" values={`${rx};${rx * 1.3};${rx * 1.3}`} keyTimes="0;.31;1" />
        <animate {...glowTiming} attributeName="ry" values={`${ry};${ry * 1.3};${ry * 1.3}`} keyTimes="0;.31;1" />
        <animate {...glowTiming} attributeName="opacity" values=".72;0;0" keyTimes="0;.31;1" />
      </ellipse>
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
  const graphRef = useRef<HTMLDivElement>(null);
  const mascotRef = useRef<HTMLSpanElement>(null);
  const geometry = useGraphGeometry(graphRef, mascotRef, ongoing);
  const counterparty = getCounterparties(deal)[0];
  const partySummary = counterparty?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认";
  const market = deal.opportunity?.market;
  const marketName = market && /^[A-Z]{2}$/.test(market) ? new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(market) : market;
  const role = { buyer: "买方", distributor: "经销伙伴", partner: "合作伙伴", counterparty: "交易方" }[counterparty?.role ?? ""] ?? "交易方";
  const mascot = <span ref={mascotRef} className={styles.mascotOrb}>
    <Image src={ongoing ? "/artwork/liu-kanshan-clipboard.webp" : "/artwork/liu-kanshan-laptop-reference.webp"} alt="" width={230} height={220} unoptimized preload />
  </span>;
  const pending = (count: number) => count ? `${count} 项待确认` : "暂无待确认";
  const nodes = [
    { id: "requirements", icon: "cube", label: "产品适配", accessibleLabel: "查看产品适配判断", count: pending(counts.pendingRequirements), warn: counts.pendingRequirements > 0 },
    { id: "risks", icon: "warning", label: "风险", accessibleLabel: "查看风险", count: pending(counts.pendingRisks), warn: counts.pendingRisks > 0 },
    { id: "compliance", icon: "shield", label: "合规", accessibleLabel: "查看合规", count: pending(counts.pendingCompliance), warn: counts.pendingCompliance > 0 },
    { id: "evidence", icon: "layers", label: "证据", accessibleLabel: "查看证据", count: `${counts.sources} 个来源`, warn: false },
  ] as const;

  return (
    <div className={styles.scene}>
      <div ref={graphRef} className={styles.graph} data-ongoing={ongoing} role="group" aria-label="商机分身关联图">
        <GraphConnections active={selected} geometry={geometry} />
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
        <TravelingSignals key={ongoing ? "delivery" : "review"} geometry={geometry} />

        <button
          type="button"
          className={styles.buyer}
          aria-label="查看交易方资料"
          aria-pressed={selected === "counterparty"}
          aria-controls="twin-inspector"
          onClick={() => onSelect("counterparty")}
        >
          <span className={styles.buyerIcon}><Icon name="building" size={40} stroke={1.3} /></span>
          <span className={styles.buyerMeta}>{role}{marketName ? ` · ${marketName}` : ""}</span>
          <strong>{partySummary}</strong>
          <span className={styles.buyerAction}>查看交易方资料</span>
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
