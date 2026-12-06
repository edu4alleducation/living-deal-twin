import { Fragment, useState, type ReactNode } from "react";
import Link from "next/link";
import { regionLabel } from "@/lib/display-format";
import type { components } from "@/lib/generated/api";
import { Icon } from "./ui";
import styles from "./workspace-chat.module.css";

type ReplyDetails = Record<string, unknown> | undefined;
type TextBlock = { kind: "paragraph" | "ul" | "ol"; lines: string[]; start?: number };
type ReplySection = { label?: unknown; text: string };
type RecoveryDecision = components["schemas"]["RecoveryDecision"];
export type ReplyChoice = { label: string; value: string } & (
  { kind: "reply" } | { kind: "delivery"; body: RecoveryDecision }
);
const recoveryDecisions: readonly RecoveryDecision["decision"][] = [
  "buyer", "qa", "qa_time", "qa_video", "decline_qa_time", "decline_qa_video",
  "reschedule", "restore_onsite", "decline_video", "reopen_video",
];

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function text(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim());
}

function textBlocks(content: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let current: TextBlock | undefined;
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      current = undefined;
      continue;
    }
    const bullet = /^(?:[•●▪]\s*|[-*]\s+)(.+)$/.exec(line);
    const numbered = /^(\d{1,3})[.)、]\s*(.+)$/.exec(line);
    const kind = bullet ? "ul" : numbered ? "ol" : "paragraph";
    if (current?.kind !== kind) {
      current = { kind, lines: [], start: numbered ? Number(numbered[1]) : undefined };
      blocks.push(current);
    }
    current.lines.push(bullet?.[1] ?? numbered?.[2] ?? line);
  }
  return blocks;
}

function ReplyText({ content, onTask, openFinding }: {
  content: string; onTask?: (task: string) => void;
  openFinding?: (label: string) => (() => void) | undefined;
}) {
  return <div className={styles.replyText}>{textBlocks(content).map((block, index) => {
    if (block.kind === "paragraph") return <p key={index}>{block.lines.join("\n")}</p>;
    const List = block.kind;
    return <List key={index} start={block.start}>
      {block.lines.map((line, lineIndex) => {
        const onClick = onTask ? () => onTask(line) : openFinding?.(line);
        return <li key={lineIndex}>{onClick
          ? <button type="button" className={onTask ? styles.pendingTask : styles.findingLink} onClick={onClick}>{line}</button>
          : line}</li>;
      })}
    </List>;
  })}</div>;
}

const pendingSection = (label: unknown) => label === "待处理" || label === "Still open";
const linkedSections = new Set(["已核对", "Verified", "已批准继续", "Approved to proceed"]);

function isChecklist(details: ReplyDetails) {
  return typeof details?.checklist_revision === "number" || (Array.isArray(details?.sections)
    && details.sections.some(section => record(section) && (pendingSection(section.label)
      || (text(section.label) && linkedSections.has(section.label)))));
}

const taskGuidanceSections = new Set([
  "合规 · 待确认资料", "Compliance evidence to check",
  "进口合规 · 清关确认", "Import compliance · customs confirmation",
]);

export function ReplyBody({ content, details, onTask, openFinding, dealChat, discoveries }: {
  content: string; details: ReplyDetails; onTask?: (task: string) => void;
  openFinding?: (label: string) => (() => void) | undefined;
  dealChat: boolean;
  discoveries?: ReactNode;
}) {
  const sections = Array.isArray(details?.sections)
    ? details.sections.filter((entry): entry is ReplySection => record(entry) && text(entry.text))
      .filter(section => !dealChat || !text(section.label) || !taskGuidanceSections.has(section.label))
    : [];
  const pendingIndex = sections.findIndex(section => pendingSection(section.label));
  const steps = Array.isArray(details?.steps) ? details.steps.filter(text) : [];
  const resolved = Array.isArray(details?.resolved_upload_checks) ? details.resolved_upload_checks.filter(record) : [];
  if (!content.trim() && !sections.length && !steps.length && !discoveries) return null;
  return <div className={styles.replyBody}>
    {content.trim() && <ReplyText content={content} />}
    {resolved.length > 0 && <section className={styles.replySection}>
      <h3>本次资料已核对</h3>
      {resolved.map((item, index) => <div key={index}>
        {text(item.label) && (openFinding?.(item.label)
          ? <button type="button" className={styles.findingLink} onClick={openFinding(item.label)}>{item.label}</button>
          : <strong>{item.label}</strong>)}
        {text(item.explanation) && <p>{item.explanation}</p>}
        {Array.isArray(item.sources) && item.sources.filter(record).map((source, sourceIndex) => {
          const url = sourceUrl(source.url);
          return url && text(source.label) ? <a key={sourceIndex} className={styles.findingLink}
            href={url} target="_blank" rel="noreferrer">{source.label} </a> : null;
        })}
      </div>)}
    </section>}
    {dealChat && text(details?.saved_library_title) && <Link className={styles.findingLink}
      href={`/compliance?q=${encodeURIComponent(details.saved_library_title.slice(0, 200))}#workspace`} prefetch={false}>
      查看工作区资料
    </Link>}
    {sections.map((section, index) => <Fragment key={index}>
      <section className={styles.replySection}>
        {text(section.label) && <h3>{section.label}</h3>}
        <ReplyText content={section.text} onTask={pendingSection(section.label)
          && !section.text.startsWith("当前没有") ? onTask : undefined}
          openFinding={text(section.label) && linkedSections.has(section.label) ? openFinding : undefined} />
      </section>
      {index === pendingIndex && discoveries}
    </Fragment>)}
    {pendingIndex === -1 && discoveries}
    {steps.length > 0 && <section className={styles.replySection}>
      <h3>下一步</h3>
      <ul>{steps.map((step, index) => <li key={index}>{step}</li>)}</ul>
    </section>}
  </div>;
}

function sourceUrl(value: unknown): string | null {
  if (!text(value) || /[\u0000-\u0020]/.test(value)) return null;
  if (/^\/(?![\\/])/.test(value)) return value;
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

function replySourceLinks(details: ReplyDetails, linkedDeal: string | null, candidateUrls: Set<string>) {
  const links = new Map<string, { label: string; page: number | null }>();
  if (Array.isArray(details?.sources)) {
    for (const source of details.sources) {
      if (!record(source) || !text(source.label)) continue;
      const url = sourceUrl(source.url);
      if (!url || candidateUrls.has(url) || (linkedDeal && url === `/twins/${linkedDeal}`)) continue;
      const index = source.page_index;
      const page = typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? index + 1 : null;
      const location = page !== null && /(?:^\/api\/v1\/|\.pdf(?:[?#]|$))/i.test(url) && !url.includes("#")
        ? `${url}#page=${page}` : url;
      if (!links.has(location)) links.set(location, { label: source.label, page });
    }
  }
  return links;
}

type DiscoveryEntry = { id: string; label: string; url: string; detail?: string; documents: string[] };

function discoveryEntries(candidates: unknown) {
  const entries = new Map<string, DiscoveryEntry & { topic: string; jurisdiction: string | null }>();
  if (!Array.isArray(candidates)) return entries;
  for (const entry of candidates) {
    if (!record(entry) || !text(entry.evidence_id) || !text(entry.label)) continue;
    const url = sourceUrl(entry.url);
    if (!url?.startsWith("http")) continue;
    const topic = text(entry.topic) ? entry.topic : "合规线索";
    const jurisdiction = text(entry.jurisdiction) ? entry.jurisdiction : null;
    const key = JSON.stringify([url, topic, jurisdiction]);
    const detail = text(entry.detail) ? entry.detail : undefined;
    const documents = Array.isArray(entry.documents) ? entry.documents.filter(text) : [];
    if (!entries.has(key)) entries.set(key, { id: entry.evidence_id, label: entry.label, url, topic, jurisdiction, detail, documents });
  }
  return entries;
}

export function PendingDiscoveries({ candidates, disabled, onDecision }: {
  candidates: unknown;
  disabled?: boolean;
  onDecision?: (evidenceId: string, decision: "accept" | "dismiss", reason?: string) => void;
}) {
  const [dismissal, setDismissal] = useState<{ id: string; reason: string }>();
  const groups = new Map<string, { topic: string; jurisdiction: string | null; entries: DiscoveryEntry[] }>();
  for (const entry of discoveryEntries(candidates).values()) {
    const key = JSON.stringify([entry.topic, entry.jurisdiction]);
    const group = groups.get(key) ?? { topic: entry.topic, jurisdiction: entry.jurisdiction, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
  }
  if (!groups.size) return null;
  return <section className={styles.replySection} aria-label="待采纳">
    <header>
      <h3>待采纳</h3>
      <p className={styles.discoveryHint}>采纳后，此线索将保存到工作区合规库，并加入本商机待处理。</p>
    </header>
    {Array.from(groups, ([key, group]) => {
      const redundantTopic = group.entries.every(entry => entry.label.toLowerCase().includes(group.topic.toLowerCase()));
      return <article className={styles.discoveryCard} key={key}>
        {!redundantTopic && <header className={styles.discoveryHeading}>
          <h4 className={styles.discoveryTopic}>{group.topic}</h4>
          {group.jurisdiction && <span>{regionLabel(group.jurisdiction)}</span>}
        </header>}
        {group.entries.map(entry => <div className={styles.sourceCandidate} key={entry.id}>
          <div className={styles.discoveryHeading}>
            <a className={styles.findingLink} href={entry.url} target="_blank" rel="noreferrer">{entry.label}</a>
            {redundantTopic && group.jurisdiction && <span>{regionLabel(group.jurisdiction)}</span>}
          </div>
          {entry.documents.length > 0 && <p>待核对资料 · {entry.documents.join("、")}</p>}
          {entry.detail && <details className={styles.taskDetails}><summary>查看来源摘录</summary><p>{entry.detail}</p></details>}
          {onDecision && <div className={styles.replyActions}>
            <button type="button" disabled={disabled} onClick={() => onDecision(entry.id, "accept")}>采纳</button>
            <button type="button" disabled={disabled} onClick={() => setDismissal({ id: entry.id, reason: "" })}>略过</button>
          </div>}
          {onDecision && dismissal?.id === entry.id && <form className={styles.replyActions} onSubmit={event => {
            event.preventDefault();
            onDecision(entry.id, "dismiss", dismissal.reason.trim() || undefined);
            setDismissal(undefined);
          }}>
            <input aria-label="略过原因（选填）" placeholder="略过原因（选填）" value={dismissal.reason}
              maxLength={500} onChange={event => setDismissal({ id: entry.id, reason: event.target.value })} />
            <button type="submit" disabled={disabled}>确认略过</button>
            <button type="button" onClick={() => setDismissal(undefined)}>取消</button>
          </form>}
        </div>)}
      </article>;
    })}
  </section>;
}

export function ReplySourceDisclosure({ details, linkedDeal, candidates }: {
  details: ReplyDetails; linkedDeal: string | null; candidates?: unknown;
}) {
  const links = replySourceLinks(details, linkedDeal, new Set(Array.from(discoveryEntries(candidates).values(), entry => entry.url)));
  if (!links.size && !isChecklist(details)) return null;
  return <details className={styles.sourceDisclosure}>
    <summary><Icon name="chevron" size={14} />来源</summary>
    {links.size ? <ul className={styles.replySources}>
      {Array.from(links, ([url, { label, page }]) => <li key={url}>
        <a href={url} target="_blank" rel="noreferrer">
          <Icon name="external" size={13} />
          <span>{label}{page !== null && <span className={styles.sourcePage}> · 第 {page} 页</span>}</span>
        </a>
      </li>)}
    </ul> : <p className={styles.sourcePage}>此回复暂无其他来源。</p>}
  </details>;
}

function recoveryChoice(choice: Record<string, unknown>): RecoveryDecision | undefined {
  const { decision, base_revision, current_start, new_start } = choice;
  const allowed = recoveryDecisions.find(item => item === decision);
  if (!allowed || typeof base_revision !== "number" || !Number.isSafeInteger(base_revision) || base_revision < 0
    || !text(current_start) || !Number.isFinite(Date.parse(current_start))) return undefined;
  if (allowed === "reschedule") {
    if (!text(new_start) || !Number.isFinite(Date.parse(new_start))) return undefined;
    return { decision: allowed, base_revision, current_start, new_start };
  }
  return { decision: allowed, base_revision, current_start, new_start: null };
}

export function ReplyChoices({ details, onChoose, disabled, delivery }: {
  details: ReplyDetails; onChoose: (choice: ReplyChoice) => void; disabled: boolean; delivery: boolean;
}) {
  const choices = new Map<string, ReplyChoice>();
  if (Array.isArray(details?.choices)) {
    for (const choice of details.choices) {
      if (!record(choice) || !text(choice.label) || !text(choice.value) || choices.has(choice.value)) continue;
      const { label, value } = choice;
      if (!delivery && (choice.kind === undefined || choice.kind === "reply")) {
        choices.set(value, { kind: "reply", value, label });
      } else if (choice.kind === "delivery" && delivery) {
        const body = recoveryChoice(choice);
        if (body) choices.set(value, { kind: "delivery", value, label, body });
      }
    }
  }
  return choices.size > 0 && <div className={styles.replyChoices} role="group" aria-label="可选回复">
    {Array.from(choices.values(), choice =>
      <button key={choice.value} type="button" disabled={disabled} onClick={() => onChoose(choice)}>
        <span>{choice.label}</span>
        {choice.kind === "reply" && <Icon name="arrow" size={14} />}
      </button>)}
  </div>;
}
