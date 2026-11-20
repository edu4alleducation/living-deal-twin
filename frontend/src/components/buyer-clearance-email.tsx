"use client";

import { useId, useState } from "react";

import { Button, fieldClass } from "@/components/ui";
import type { DealDetail } from "@/lib/product-api/types";

import styles from "./twin-detail-sections.module.css";

const languages = { en: "English", de: "Deutsch", zh: "中文" } as const;
type DraftLanguage = keyof typeof languages;

function defaultLanguage(market?: string | null): DraftLanguage {
  const country = market?.trim().toUpperCase() ?? "";
  if (["DE", "GERMANY", "DEUTSCHLAND", "德国", "AT", "AUSTRIA", "ÖSTERREICH", "奥地利"].includes(country)) return "de";
  if (["CN", "CHINA", "中国"].includes(country)) return "zh";
  return "en";
}

function clearanceEmail(deal: DealDetail, language: DraftLanguage) {
  const buyer = deal.parties.find((party) => party.role === "buyer")?.company_name ?? deal.opportunity?.buyer_label;
  const supplier = deal.manufacturer.legal_name;
  const sku = deal.product?.sku;
  const reference = sku ? ` — ${sku}` : "";

  switch (language) {
    case "de":
      return {
        subjectLabel: "Betreff",
        subject: `Angaben zur Einfuhrverzollung${reference}`,
        body: [
          buyer ? `Guten Tag liebes Team von ${buyer},` : "Guten Tag,",
          "wir bereiten unser Angebot zu Ihrer Anfrage vor. Könnten Sie uns bitte für die Einfuhrverzollung folgende Angaben bestätigen?",
          "1. Vollständiger Firmenname des Unternehmens, das als Anmelder auftritt\n2. EORI-Nummer, die für diese Einfuhranmeldung verwendet wird",
          "Vielen Dank für Ihre Unterstützung.",
          `Mit freundlichen Grüßen\n${supplier}`,
        ].join("\n\n"),
      };
    case "zh":
      return {
        subjectLabel: "主题",
        subject: `请确认进口申报信息${reference}`,
        body: [
          buyer ? `${buyer} 团队，您好！` : "您好！",
          "我们正在准备贵方询盘的报价。为核对进口清关资料，烦请确认以下两项信息：",
          "1. 本次进口申报主体的完整注册名称\n2. 本次进口申报使用的 EORI 号码",
          `感谢您的协助！\n${supplier}`,
        ].join("\n\n"),
      };
    case "en":
      return {
        subjectLabel: "Subject",
        subject: `Import clearance details${reference}`,
        body: [
          buyer ? `Hello ${buyer} team,` : "Hello,",
          "We’re preparing a quote for your enquiry. Could you please confirm the following details for import clearance?",
          "1. The full legal name of the company acting as the customs declarant\n2. The EORI number that will be used for this import declaration",
          `Thank you for your help.\n\nKind regards,\n${supplier}`,
        ].join("\n\n"),
      };
  }
}

export function BuyerClearanceEmail({ deal }: { deal: DealDetail }) {
  const languageId = useId();
  const [language, setLanguage] = useState(() => defaultLanguage(deal.opportunity?.market));
  const [status, setStatus] = useState("");
  const { subjectLabel, subject, body } = clearanceEmail(deal, language);

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(`${subjectLabel}: ${subject}\n\n${body}`);
      setStatus("已复制邮件");
    } catch {
      setStatus("复制失败，请选中邮件文字手动复制。");
    }
  }

  return <details className={styles.emailDraft}>
    <summary>起草邮件向买方索取</summary>
    <div className={styles.emailControls}>
      <label htmlFor={languageId}>邮件语言</label>
      <select id={languageId} className={fieldClass()} value={language} onChange={(event) => {
        setLanguage(event.target.value as DraftLanguage);
        setStatus("");
      }}>
        {Object.entries(languages).map(([code, label]) => <option key={code} value={code} lang={code}>{label}</option>)}
      </select>
      <Button type="button" tone="quiet" onClick={() => void copyEmail()}>复制邮件</Button>
      {status ? <span role="status">{status}</span> : null}
    </div>
    <div className={styles.emailPreview} lang={language}>
      <p><strong>{subjectLabel}:</strong> {subject}</p>
      <p>{body}</p>
    </div>
  </details>;
}
