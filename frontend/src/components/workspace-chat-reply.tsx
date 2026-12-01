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

const linkedSections = new Set(["已核对", "Verified", "已批准继续", "Approved to proceed"]);

export function ReplyBody({ content, details, onTask, openFinding }: {
  content: string; details: ReplyDetails; onTask?: (task: string) => void;
  openFinding?: (label: string) => (() => void) | undefined;
}) {
  const sections = Array.isArray(details?.sections)
    ? details.sections.filter((entry): entry is ReplySection => record(entry) && text(entry.text))
    : [];
  const steps = Array.isArray(details?.steps) ? details.steps.filter(text) : [];
  if (!content.trim() && !sections.length && !steps.length) return null;
  return <div className={styles.replyBody}>
    {content.trim() && <ReplyText content={content} />}
    {sections.map((section, index) => <section className={styles.replySection} key={index}>
      {text(section.label) && <h3>{section.label}</h3>}
      <ReplyText content={section.text} onTask={(section.label === "待处理" || section.label === "Still open")
        && !section.text.startsWith("当前没有") ? onTask : undefined}
        openFinding={text(section.label) && linkedSections.has(section.label) ? openFinding : undefined} />
    </section>)}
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

export function ReplySources({ details, linkedDeal }: { details: ReplyDetails; linkedDeal: string | null }) {
  const links = new Map<string, { label: string; page: number | null }>();
  if (Array.isArray(details?.sources)) {
    for (const source of details.sources) {
      if (!record(source) || !text(source.label)) continue;
      const url = sourceUrl(source.url);
      if (!url || (linkedDeal && url === `/twins/${linkedDeal}`)) continue;
      const index = source.page_index;
      const page = typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? index + 1 : null;
      const location = page !== null && /(?:^\/api\/v1\/|\.pdf(?:[?#]|$))/i.test(url) && !url.includes("#")
        ? `${url}#page=${page}` : url;
      if (!links.has(location)) links.set(location, { label: source.label, page });
    }
  }
  return links.size > 0 && <ul className={styles.replySources} aria-label="来源">
    {Array.from(links, ([url, { label, page }]) => <li key={url}>
      <a href={url} target="_blank" rel="noreferrer">
        <Icon name="external" size={13} />
        <span>{label}{page !== null && <span className={styles.sourcePage}> · 第 {page} 页</span>}</span>
      </a>
    </li>)}
  </ul>;
}


export function ComplianceDiscoveryCards({ details, disabled, onDecision }: {
  details: ReplyDetails;
  disabled: boolean;
  onDecision?: (evidenceId: string, decision: "accept" | "dismiss") => void;
}) {
  const candidates = Array.isArray(details?.compliance_discoveries) ? details.compliance_discoveries : [];
  const entries = candidates.flatMap(entry => {
    if (!record(entry) || !text(entry.evidence_id) || !text(entry.label) || !text(entry.detail)) return [];
    const url = sourceUrl(entry.url);
    return url?.startsWith("http") ? [{ id: entry.evidence_id, label: entry.label, detail: entry.detail, url }] : [];
  });
  if (!entries.length) return null;
  return <section className={styles.replySection} aria-label="知乎发现 · 待采纳">
    <h3>知乎发现 · 待采纳</h3>
    {entries.map(entry => <div key={entry.id} className="mt-2 space-y-1">
      <a className={styles.findingLink} href={entry.url} target="_blank" rel="noreferrer">{entry.label}</a>
      <p>{entry.detail}</p>
      {onDecision && <div className={styles.replyActions}>
        <button type="button" disabled={disabled} onClick={() => onDecision(entry.id, "accept")}>采纳并保存到合规库</button>
        <button type="button" disabled={disabled} onClick={() => onDecision(entry.id, "dismiss")}>略过</button>
      </div>}
    </div>)}
  </section>;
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
