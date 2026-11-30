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

function ReplyText({ content, onTask }: { content: string; onTask?: (task: string) => void }) {
  return <div className={styles.replyText}>{textBlocks(content).map((block, index) => {
    if (block.kind === "paragraph") return <p key={index}>{block.lines.join("\n")}</p>;
    const List = block.kind;
    return <List key={index} start={block.start}>
      {block.lines.map((line, lineIndex) => <li key={lineIndex}>{onTask
        ? <button type="button" className={styles.pendingTask} onClick={() => onTask(line)}>{line}</button>
        : line}</li>)}
    </List>;
  })}</div>;
}

export function ReplyBody({ content, details, onTask }: { content: string; details: ReplyDetails; onTask?: (task: string) => void }) {
  const sections = Array.isArray(details?.sections)
    ? details.sections.filter((entry): entry is ReplySection => record(entry) && text(entry.text))
    : [];
  const pending = sections.find(section => section.label === "待处理" || section.label === "Still open")?.text ?? "";
  const steps = Array.isArray(details?.steps) ? details.steps.filter(text).filter(step =>
    !(pending.includes("安装或操作手册") && (/^上传.*安装或操作手册，注明适用型号和版本。$/.test(step)
      || /^Upload the installation or operating manual for .+ with its revision\.$/.test(step))) &&
    !(pending.includes("买方身份核实") && (step === "向买方索取注册地和登记编号或 LEI，供主体核实。"
      || step === "Request the buyer’s registration jurisdiction and registration number or LEI.")) &&
    !(pending.includes("OpenSanctions 筛查") && (step === "请合规负责人复核命中对象的身份和名单记录，完成复核后再决定是否报价。"
      || step === "Ask the reviewer to verify the matched identity and list record before quoting."))
  ) : [];
  if (!content.trim() && !sections.length && !steps.length) return null;
  return <div className={styles.replyBody}>
    {content.trim() && <ReplyText content={content} />}
    {sections.map((section, index) => <section className={styles.replySection} key={index}>
      {text(section.label) && <h3>{section.label}</h3>}
      <ReplyText content={section.text} onTask={(section.label === "待处理" || section.label === "Still open")
        && !section.text.startsWith("当前没有") ? onTask : undefined} />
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
