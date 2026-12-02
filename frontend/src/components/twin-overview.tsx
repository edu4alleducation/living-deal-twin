import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { CompanyProfileDrawer } from "@/components/company-profile-drawer";
import { TwinDrawerReadyProvider } from "@/components/twin-drawer-motion";
import { Icon } from "@/components/ui";
import { TwinDog } from "@/components/twin-dog";
import { TwinSectionPreview, type TwinOverviewCounts, type TwinPreviewSelection } from "@/components/twin-detail-sections";
import { getAssessmentCounts } from "@/lib/twin-overview-assessment";
import { regionFlag, regionLabel } from "@/lib/display-format";
import type { components } from "@/lib/generated/api";
import type { DealDetail } from "@/lib/product-api/types";

import styles from "./twin-overview.module.css";

export type TwinPanel = "requirements" | "risks" | "compliance" | "evidence" | "actions" | "activity" | "counterparty" | "delivery";
type OverviewSection = "requirements" | "risks" | "compliance" | "evidence";
type QuotePacket = components["schemas"]["QuotePacket"];

const sections: Array<{ id: OverviewSection; title: string; icon: string; label: string }> = [
  { id: "requirements", title: "产品适配", icon: "cube", label: "查看产品适配判断" },
  { id: "risks", title: "风险", icon: "warning", label: "查看风险" },
  { id: "compliance", title: "合规", icon: "shield", label: "查看合规" },
  { id: "evidence", title: "证据档案", icon: "layers", label: "查看证据" },
];

function animationMilliseconds(value: string) {
  const token = value.split(",")[0]?.trim() ?? "";
  const amount = Number.parseFloat(token);
  if (!Number.isFinite(amount)) return 0;
  return token.endsWith("ms") ? amount : amount * 1000;
}

export function getCounterparties(deal: DealDetail) {
  const buyer = deal.parties.find(party => party.role === "buyer");
  return [...(buyer ? [buyer] : []), ...deal.parties.filter(party => party !== buyer && party.role !== "manufacturer")];
}

export function TwinCounterparty({ deal }: { deal: DealDetail }) {
  const party = getCounterparties(deal)[0];
  const name = party?.company_name ?? deal.opportunity?.buyer_label ?? "交易方待确认";
  const companyId = party?.company_id?.trim();
  const market = deal.opportunity?.market;
  const role = ({ buyer: "买方", distributor: "经销伙伴", partner: "合作伙伴", counterparty: "交易方" } as Record<string, string>)[party?.role ?? ""] ?? "交易方";
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = <><span>{role}</span><span aria-hidden="true">·</span><span>{name}</span>{market ? <><span aria-hidden="true">·</span><span className={styles.market}><span role="img" aria-label={regionLabel(market)}>{regionFlag(market)}</span>{regionLabel(market)}</span></> : null}</>;
  return <div className={styles.counterpartyRow}>
    {companyId ? <button ref={trigger} type="button" className={styles.counterparty} aria-label="查看交易方资料" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{content}<Icon name="chevron" size={14} /></button>
      : <div className={styles.counterparty}>{content}</div>}
    {companyId && open ? <CompanyProfileDrawer companyId={companyId} companyName={name} onClose={() => { setOpen(false); window.requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })); }} /> : null}
  </div>;
}

function SectionDrawer({ section, panelRef, children, onClose }: {
  section: OverviewSection; panelRef: RefObject<HTMLElement | null>; children: ReactNode; onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement | null>(null);
  const exiting = useRef(false);
  const latestClose = useRef(onClose);
  const [drawerReady, setDrawerReady] = useState(false);
  useEffect(() => { latestClose.current = onClose; }, [onClose]);
  useEffect(() => {
    const element = drawer.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setDrawerReady(true);
      return;
    }
    const style = window.getComputedStyle(element);
    const animationName = style.animationName.split(",")[0]?.trim();
    const duration = animationMilliseconds(style.animationDuration);
    const delay = animationMilliseconds(style.animationDelay);
    if (!animationName || animationName === "none" || duration + delay <= 0) {
      setDrawerReady(true);
      return;
    }
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target === element) setDrawerReady(true);
    };
    element.addEventListener("animationend", onAnimationEnd);
    const fallback = window.setTimeout(() => setDrawerReady(true), duration + delay + 80);
    return () => {
      element.removeEventListener("animationend", onAnimationEnd);
      window.clearTimeout(fallback);
    };
  }, []);
  const dismiss = useCallback(() => {
    if (exiting.current) return;
    const element = drawer.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { latestClose.current(); return; }
    exiting.current = true;
    const animation = element.animate([{ transform: "translateX(0)" }, { transform: "translateX(100%)" }], { duration: 220, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" });
    void animation.finished.then(() => latestClose.current()).catch(() => { exiting.current = false; });
  }, []);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus({ preventScroll: true });
    function keydown(event: KeyboardEvent) {
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]'));
      if (event.defaultPrevented || dialogs.at(-1) !== panelRef.current || document.querySelector("dialog[open]")) return;
      if (event.key === "Escape") { event.preventDefault(); dismiss(); }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = Array.from(panelRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')).filter(el => el.getClientRects().length);
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    window.addEventListener("keydown", keydown);
    return () => { window.removeEventListener("keydown", keydown); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, [panelRef, dismiss]);
  return <div className={styles.overlay} data-twin-overview-overlay onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <TwinDrawerReadyProvider ready={drawerReady}>
      <aside ref={element => { drawer.current = element; panelRef.current = element; }} id="twin-inspector" className={styles.drawer} role="dialog" aria-modal="true" aria-label={sections.find(item => item.id === section)?.title} data-twin-overview-drawer={section} data-drawer-ready={drawerReady} tabIndex={-1}>
        <button ref={close} type="button" className={styles.drawerClose} aria-label="关闭商机详情" onClick={dismiss}><Icon name="close" size={22} /></button>
        <div className={styles.drawerContent} key={section}>{children}</div>
      </aside>
    </TwinDrawerReadyProvider>
  </div>;
}

type TwinOverviewProps = {
  deal: DealDetail;
  selected: TwinPanel | null;
  counts: TwinOverviewCounts;
  packet?: QuotePacket | null;
  onSelect: (section: TwinPanel, options?: { reveal?: boolean; selection?: TwinPreviewSelection }) => void;
  onClose: () => void;
  panelRef: RefObject<HTMLElement | null>;
  children: ReactNode;
};

export function TwinOverview({ deal, selected, counts, packet, onSelect, onClose, panelRef, children }: TwinOverviewProps) {
  const dogArea = useRef<HTMLDivElement>(null);
  const [sourceCount, setSourceCount] = useState<number | null>(null);
  const { requirementTotal } = getAssessmentCounts(deal, packet);
  const activeSection = sections.find(item => item.id === selected)?.id;
  const countFor = (section: OverviewSection) => section === "requirements" ? `${requirementTotal} 项要求`
    : section === "risks" ? `${counts.pendingRisks} 项待核对`
      : section === "compliance" ? `${counts.pendingCompliance} 项待处理` : `${sourceCount ?? counts.sources} 个来源`;
  return <div className={styles.scene}>
    <div className={styles.grid} role="group" aria-label="商机分身关联图" data-twin-overview-grid>
      {sections.map(({ id, title, icon, label }) => <div key={id} className={styles.cardShell} data-corner={id}>
        <svg className={styles.cornerAccent} viewBox="0 0 80 80" fill="none" aria-hidden="true">
          <path d="M6 56V22A16 16 0 0 1 22 6H56" stroke="#309ce5" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
        <section className={styles.card} data-overview-card={id} aria-labelledby={`overview-${id}-heading`}
        onClick={event => { if (event.target instanceof Element && !event.target.closest("button, a")) onSelect(id, { reveal: false }); }}>
        <button className={styles.cardHeader} type="button" onClick={() => onSelect(id, { reveal: false })} aria-label={label} aria-haspopup="dialog" aria-controls={activeSection === id ? "twin-inspector" : undefined}>
          <h2 id={`overview-${id}-heading`} className={styles.cardTitle}><Icon name={icon} size={23} stroke={1.5} /><span>{title}</span></h2>
          <span className={styles.cardCount}>{countFor(id)}</span>
        </button>
        <div className={styles.cardBody}><TwinSectionPreview section={id} deal={deal} packet={packet} onOpen={selection => onSelect(id, { reveal: false, selection })} onSourceCount={id === "evidence" ? setSourceCount : undefined} /></div>
      </section></div>)}
      <div ref={dogArea} className={styles.dogDock} data-overview-dog>
        <svg className={styles.dogRing} viewBox="0 0 240 240" fill="none" aria-hidden="true">
          <circle cx="120" cy="120" r="117" stroke="#28668e" strokeWidth="1" />
          <circle cx="120" cy="120" r="122" stroke="#309ce5" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="104 87" transform="rotate(-156 120 120)" />
          <circle cx="120" cy="120" r="110" stroke="#1e405b" strokeWidth=".8" />
        </svg>
        <div className={styles.dogModel}><TwinDog trackingAreaRef={dogArea} trackingMode="screen" /></div>
      </div>
    </div>
    {activeSection ? <SectionDrawer section={activeSection} panelRef={panelRef} onClose={onClose}>{children}</SectionDrawer> : null}
  </div>;
}
