import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";

import { CompanyProfileDrawer } from "@/components/company-profile-drawer";
import { Icon } from "@/components/ui";
import { TwinDog } from "@/components/twin-dog";
import type { TwinOverviewCounts } from "@/components/twin-detail-sections";
import { regionFlag, regionLabel } from "@/lib/display-format";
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

type GraphNode = "requirements" | "risks" | "compliance" | "evidence";
type TooltipPlacement = "top" | "bottom" | "stage-top";
type TooltipPosition = { left: number; top: number; side: "left" | "right"; placement: TooltipPlacement };

type TwinOverviewProps = {
  deal: DealDetail;
  selected: TwinPanel;
  ongoing: boolean;
  counts: TwinOverviewCounts;
  onSelect: (section: TwinPanel, options?: { reveal?: boolean }) => void;
  panelRef: RefObject<HTMLElement | null>;
  children: ReactNode;
};

type OrbitNode = {
  id: GraphNode;
  icon: string;
  label: string;
  accessibleLabel: string;
  count: number;
  status: string;
  warn: boolean;
};

const ORBIT_PHASE: Record<GraphNode, string> = {
  requirements: "-45deg",
  risks: "45deg",
  compliance: "225deg",
  evidence: "135deg",
};

function pendingStatus(count: number) {
  return count ? `${count} 项待处理` : "暂无待处理";
}

export function TwinOverview({ deal, selected, counts, onSelect, panelRef, children }: TwinOverviewProps) {
  const graphRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dogRef = useRef<HTMLDivElement>(null);
  const tooltipTimer = useRef<number | null>(null);
  const tooltipPositions = useRef(new Map<GraphNode, TooltipPosition>());
  const [activeTooltip, setActiveTooltip] = useState<GraphNode | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState<TooltipPosition | null>(null);
  const [touchTooltip, setTouchTooltip] = useState<GraphNode | null>(null);
  const [focusedNode, setFocusedNode] = useState<GraphNode | null>(null);
  const buyerButtonRef = useRef<HTMLButtonElement>(null);
  const [companyDrawerOpen, setCompanyDrawerOpen] = useState(false);
  const counterparty = getCounterparties(deal)[0];
  const partySummary = counterparty?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认";
  const market = deal.opportunity?.market;
  const role = { buyer: "买方", distributor: "经销伙伴", partner: "合作伙伴", counterparty: "交易方" }[counterparty?.role ?? ""] ?? "交易方";
  const nodes: readonly OrbitNode[] = [
    { id: "requirements", icon: "cube", label: "产品适配", accessibleLabel: "查看产品适配判断", count: counts.pendingRequirements, status: pendingStatus(counts.pendingRequirements), warn: counts.pendingRequirements > 0 },
    { id: "risks", icon: "warning", label: "风险", accessibleLabel: "查看风险", count: counts.pendingRisks, status: counts.pendingRisks ? `${counts.pendingRisks} 项待核对` : "暂无待核对", warn: counts.pendingRisks > 0 },
    { id: "compliance", icon: "shield", label: "合规", accessibleLabel: "查看合规", count: counts.pendingCompliance, status: pendingStatus(counts.pendingCompliance), warn: counts.pendingCompliance > 0 },
    { id: "evidence", icon: "layers", label: "证据", accessibleLabel: "查看证据", count: counts.sources, status: `${counts.sources} 个来源`, warn: false },
  ];
  const activeNode = activeTooltip ? nodes.find((node) => node.id === activeTooltip) : undefined;
  const companyId = counterparty?.company_id?.trim() || null;

  function closeCompanyDrawer() {
    setCompanyDrawerOpen(false);
    window.requestAnimationFrame(() => buyerButtonRef.current?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    const inspector = panelRef.current;
    if (!inspector) return;

    inspector.scrollTop = 0;
    let frame = 0;
    let lastHeight = "";
    const measure = () => {
      frame = 0;
      const main = inspector.closest("main");
      const bottomSpace = Math.max(24, main ? parseFloat(getComputedStyle(main).paddingBottom) || 0 : 0);
      const availableHeight = Math.max(0, window.innerHeight - inspector.getBoundingClientRect().top - bottomSpace);
      const nextHeight = `${availableHeight}px`;
      if (nextHeight === lastHeight) return;
      lastHeight = nextHeight;
      inspector.style.setProperty("--twin-inspector-available-height", nextHeight);
    };
    const scheduleMeasure = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleMeasure);
    observer?.observe(inspector);
    if (inspector.parentElement) observer?.observe(inspector.parentElement);
    const main = inspector.closest("main");
    if (main) observer?.observe(main);
    scheduleMeasure();
    window.addEventListener("resize", scheduleMeasure);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
    };
  }, [panelRef, selected]);

  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      if (graphRef.current && event.target instanceof Node && graphRef.current.contains(event.target)) return;
      if (tooltipTimer.current !== null) window.clearTimeout(tooltipTimer.current);
      tooltipTimer.current = null;
      setActiveTooltip(null);
      setTooltipPosition(null);
      setTouchTooltip(null);
      setFocusedNode(null);
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (tooltipTimer.current !== null) window.clearTimeout(tooltipTimer.current);
      tooltipTimer.current = null;
      setActiveTooltip(null);
      setTooltipPosition(null);
      setTouchTooltip(null);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissEscape);
    return () => {
      if (tooltipTimer.current !== null) window.clearTimeout(tooltipTimer.current);
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissEscape);
    };
  }, []);

  const positionTooltip = useCallback((node: GraphNode, button: HTMLButtonElement) => {
    const stage = stageRef.current;
    const dog = dogRef.current;
    if (!stage) return null;
    const stageBounds = stage.getBoundingClientRect();
    const buttonBounds = button.getBoundingClientRect();
    const dogBounds = dog?.getBoundingClientRect();
    const buttonCenterX = buttonBounds.left + buttonBounds.width / 2;
    const buttonCenterY = buttonBounds.top + buttonBounds.height / 2;
    const stageCenterX = stageBounds.left + stageBounds.width / 2;
    const stageCenterY = stageBounds.top + stageBounds.height / 2;
    const side: TooltipPosition["side"] = buttonCenterX < stageCenterX ? "left" : "right";
    const tooltipWidth = 140;
    const anchor = side === "left" ? buttonBounds.left - stageBounds.left : buttonBounds.right - stageBounds.left;
    const stageMin = side === "left" ? 0 : tooltipWidth;
    const stageMax = side === "left" ? Math.max(0, stageBounds.width - tooltipWidth) : stageBounds.width;
    const viewportMin = side === "left" ? Math.max(0, -stageBounds.left) : Math.max(tooltipWidth, -stageBounds.left + tooltipWidth);
    const viewportMax = side === "left" ? window.innerWidth - stageBounds.left - tooltipWidth : window.innerWidth - stageBounds.left;
    const lower = Math.max(stageMin, viewportMin);
    const upper = Math.min(stageMax, viewportMax);
    const left = upper >= lower ? Math.min(Math.max(anchor, lower), upper) : anchor;
    const estimatedHeight = 58;
    const gap = 10;
    const reserve = 56;
    const dogTop = dogBounds ? dogBounds.top - stageBounds.top : stageBounds.height * .34;
    const dogBottom = dogBounds ? dogBounds.bottom - stageBounds.top : stageBounds.height * .66;
    const aboveAnchor = buttonBounds.top - stageBounds.top - gap;
    const belowAnchor = buttonBounds.bottom - stageBounds.top + gap;
    const candidate = buttonCenterY < stageCenterY ? "top" : "bottom";
    let placement: TooltipPlacement = candidate;
    let top = candidate === "top" ? aboveAnchor : belowAnchor;
    const candidateTop = candidate === "top" ? top - estimatedHeight : top;
    const overlapsDog = candidateTop < dogBottom && candidateTop + estimatedHeight > dogTop;
    if (overlapsDog) {
      top = candidate === "top"
        ? Math.min(buttonBounds.top, dogBounds?.top ?? buttonBounds.top) - stageBounds.top - gap
        : Math.max(buttonBounds.bottom, dogBounds?.bottom ?? buttonBounds.bottom) - stageBounds.top + gap;
    }
    const actualTop = candidate === "top" ? top - estimatedHeight : top;
    const viewportTop = stageBounds.top + actualTop;
    const viewportBottom = stageBounds.top + top + (candidate === "top" ? 0 : estimatedHeight);
    if (viewportTop < reserve || viewportBottom > window.innerHeight - reserve) {
      placement = "stage-top";
      top = Math.max(-reserve, reserve - stageBounds.top);
    }
    const position = { left, top, side, placement };
    tooltipPositions.current.set(node, position);
    return position;
  }, []);

  useEffect(() => {
    if (!activeTooltip) return;
    const followMoon = () => {
      const button = stageRef.current?.querySelector<HTMLButtonElement>(`[data-node="${activeTooltip}"]`);
      if (!button || document.hidden) return;
      setTooltipPosition(positionTooltip(activeTooltip, button));
    };
    const timer = window.setInterval(followMoon, 100);
    return () => window.clearInterval(timer);
  }, [activeTooltip, positionTooltip]);

  function cancelTooltipHide() {
    if (tooltipTimer.current !== null) window.clearTimeout(tooltipTimer.current);
    tooltipTimer.current = null;
  }

  function showTooltip(node: GraphNode, button: HTMLButtonElement, pointerType?: string) {
    cancelTooltipHide();
    const position = positionTooltip(node, button) ?? tooltipPositions.current.get(node) ?? null;
    setActiveTooltip(node);
    setTooltipPosition(position);
    if (pointerType === "touch") setTouchTooltip(node);
    else if (pointerType) setTouchTooltip(null);
  }

  function hideTooltip(node: GraphNode, ignoreFocus = false) {
    if (touchTooltip === node || (!ignoreFocus && focusedNode === node)) return;
    cancelTooltipHide();
    tooltipTimer.current = window.setTimeout(() => {
      tooltipTimer.current = null;
      if (focusedNode && !(ignoreFocus && focusedNode === node)) {
        setActiveTooltip(focusedNode);
        setTooltipPosition(tooltipPositions.current.get(focusedNode) ?? null);
      } else {
        setActiveTooltip((current) => current === node ? null : current);
      }
    }, 180);
  }

  return (
    <div className={styles.scene}>
      <div
        ref={graphRef}
        className={styles.graph}
        role="group"
        aria-label="商机分身关联图"
        onPointerDown={(event) => {
          const target = event.target;
          if (!(target instanceof Element) || !target.closest("[data-node]")) {
            cancelTooltipHide();
            setActiveTooltip(null);
            setTooltipPosition(null);
            setTouchTooltip(null);
            setFocusedNode(null);
          }
        }}
      >
        <div
          ref={stageRef}
          className={styles.orbitStage}
          data-orbit-stage

        >
          <div className={styles.orbitPath} data-orbit-path aria-hidden="true" />
          <div className={styles.orbitRipples} aria-hidden="true">
            <span className={styles.orbitRipple} data-dog-ripple />
            <span className={styles.orbitRipple} data-dog-ripple />
            <span className={styles.orbitRipple} data-dog-ripple />
          </div>
          <div className={styles.orbitRotor} data-orbit-rotor>
            {nodes.map((node) => (
              <div
                key={node.id}
                className={styles.orbitMoon}
                style={{ "--orbit-phase": ORBIT_PHASE[node.id] } as CSSProperties}
              >
                <button
                  type="button"
                  data-node={node.id}
                  className={styles.node}
                  aria-label={node.accessibleLabel}
                  aria-describedby={`twin-node-${node.id}-description`}
                  aria-pressed={selected === node.id}
                  aria-controls="twin-inspector"
                  onClick={() => onSelect(node.id, { reveal: false })}
                  onPointerDown={(event) => showTooltip(node.id, event.currentTarget, event.pointerType)}
                  onPointerEnter={(event) => showTooltip(node.id, event.currentTarget, event.pointerType)}
                  onPointerLeave={() => hideTooltip(node.id)}
                  onFocus={(event) => {
                    setFocusedNode(node.id);
                    showTooltip(node.id, event.currentTarget);
                  }}
                  onBlur={() => {
                    setFocusedNode(null);
                    if (touchTooltip !== node.id) hideTooltip(node.id, true);
                  }}
                >
                  <span className={styles.nodeCounter}>
                    <Icon name={node.icon} size={27} />
                    <span className={styles.nodeBadge} data-node-count aria-hidden="true">{node.count}</span>
                    {node.warn ? <span className={styles.nodeWarning} data-warning-dot aria-hidden="true" /> : null}
                  </span>
                  <span id={`twin-node-${node.id}-description`} className={styles.nodeDescription}>{`${node.label}：${node.status}`}</span>
                </button>
              </div>
            ))}
          </div>

          <div ref={dogRef} className={styles.orbitDog}>
            <TwinDog trackingAreaRef={graphRef} />
          </div>

          {activeNode && tooltipPosition ? (
            <span
              className={styles.orbitTooltip}
              role="tooltip"
              data-tooltip-for={activeNode.id}
              data-side={tooltipPosition.side}
              data-placement={tooltipPosition.placement}
              style={{ left: `${tooltipPosition.left}px`, top: `${tooltipPosition.top}px` }}
              onPointerEnter={cancelTooltipHide}
              onPointerLeave={() => hideTooltip(activeNode.id)}
            >
              <strong>{activeNode.label}</strong>
              <span>{activeNode.status}</span>
            </span>
          ) : null}
        </div>

        {companyId ? <button
          type="button"
          ref={buyerButtonRef}
          className={styles.buyer}
          aria-label="查看交易方资料"
          aria-haspopup="dialog"
          aria-expanded={companyDrawerOpen}
          onClick={() => setCompanyDrawerOpen(true)}
        >
          <span className={styles.buyerIcon} aria-hidden="true">
            <svg viewBox="0 0 48 56" aria-hidden="true" focusable="false">
              <ellipse cx="24" cy="52" rx="15" ry="2" fill="#07111d" opacity=".56" />
              <polygon points="7,13 24,5 41,14 24,23" fill="#80a8c5" />
              <polygon points="7,13 24,23 24,49 7,39" fill="#4e7293" />
              <polygon points="24,23 41,14 41,40 24,49" fill="#293e56" />
              <path d="M7 13 24 23 41 14M24 23v26M7 39l17 10 17-9" fill="none" stroke="#a6c2d7" strokeWidth="1" opacity=".68" strokeLinecap="round" strokeLinejoin="round" />
              <path d="m12 25 4 2v4l-4-2zm7 4 3 1.5v4l-3-1.5z" fill="#a4c1d6" opacity=".7" />
              <path d="m28 27 4-2v4l-4 2zm0 7 4-2v4l-4 2z" fill="#91aec4" opacity=".52" />
            </svg>
          </span>
          <span className={styles.buyerText}>
            <span className={styles.buyerRole}>{role}</span>
            <span className={styles.buyerName}>{partySummary}</span>
          </span>
          <span className={styles.buyerAside}>
            {market ? <span className={styles.buyerFlag} role="img" aria-label={regionLabel(market)} title={regionLabel(market)}>{regionFlag(market) || regionLabel(market)}</span> : null}
            <Icon name="chevron" size={15} />
          </span>
        </button> : <div
          className={styles.buyer}
          aria-disabled="true"
          aria-label="交易方资料待确认"
        >
          <span className={styles.buyerIcon} aria-hidden="true">
            <svg viewBox="0 0 48 56" aria-hidden="true" focusable="false">
              <ellipse cx="24" cy="52" rx="15" ry="2" fill="#07111d" opacity=".56" />
              <polygon points="7,13 24,5 41,14 24,23" fill="#80a8c5" />
              <polygon points="7,13 24,23 24,49 7,39" fill="#4e7293" />
              <polygon points="24,23 41,14 41,40 24,49" fill="#293e56" />
              <path d="M7 13 24 23 41 14M24 23v26M7 39l17 10 17-9" fill="none" stroke="#a6c2d7" strokeWidth="1" opacity=".68" strokeLinecap="round" strokeLinejoin="round" />
              <path d="m12 25 4 2v4l-4-2zm7 4 3 1.5v4l-3-1.5z" fill="#a4c1d6" opacity=".7" />
              <path d="m28 27 4-2v4l-4 2zm0 7 4-2v4l-4 2z" fill="#91aec4" opacity=".52" />
            </svg>
          </span>
          <span className={styles.buyerText}>
            <span className={styles.buyerRole}>{role}</span>
            <span className={styles.buyerName}>{partySummary}</span>
          </span>
          <span className={styles.buyerAside}>
            {market ? <span className={styles.buyerFlag} role="img" aria-label={regionLabel(market)} title={regionLabel(market)}>{regionFlag(market) || regionLabel(market)}</span> : null}
          </span>
        </div>}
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

      {companyId && companyDrawerOpen ? <CompanyProfileDrawer
        companyId={companyId}
        companyName={partySummary}
        onClose={closeCompanyDrawer}
      /> : null}
    </div>
  );
}
