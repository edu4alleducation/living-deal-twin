"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";

import { Dropdown } from "@/components/dropdown";
import { Button, fieldClass, Icon } from "@/components/ui";
import { regionCode, regionLabel, regionOptions } from "@/lib/display-format";
import { ApiError, workspaceRecordApi } from "@/lib/product-api/client";
import type { ComplianceLibraryItem } from "@/lib/product-api/compliance-types";
import type { CompliancePdfPreview } from "@/lib/product-api/workspace-records";
import styles from "./temporary-compliance-chat.module.css";

const generalMarket = "general";
const markets = [
  { value: generalMarket, label: "通用资料", terms: ["通用", "global", "general"] },
  ...regionOptions(),
];

function inferMarket(result: CompliancePdfPreview) {
  const candidates = new Map(result.markets.map(source => [regionCode(source.value), source]));
  const code = candidates.size === 1 ? candidates.keys().next().value : undefined;
  const source = code ? candidates.get(code) : undefined;
  return source && code ? { ...source, code } : undefined;
}

export function TemporaryComplianceChat({ onClose, initialFile }: { onClose: () => void; initialFile?: File }) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<CompliancePdfPreview>();
  const [title, setTitle] = useState("");
  const [country, setCountry] = useState("");
  const [description, setDescription] = useState("");
  const [saved, setSaved] = useState<ComplianceLibraryItem>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef(false);
  const headingId = useId();
  const inferred = preview && inferMarket(preview);

  const analyse = useCallback(async (selected: File) => {
    if (request.current) return;
    if (!selected.name.toLowerCase().endsWith(".pdf") || selected.size > 3 * 1024 * 1024) {
      setError("请选择 3 MB 以内的 PDF。");
      return;
    }
    request.current = true;
    setBusy(true);
    setError("");
    setFile(selected);
    setPreview(undefined);
    setTitle(selected.name.replace(/\.pdf$/i, "").slice(0, 255));
    setDescription("");
    setCountry("");
    try {
      const result = await workspaceRecordApi.previewCompliancePdf(selected);
      setPreview(result);
      setCountry(inferMarket(result)?.code ?? "");
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "暂时无法读取 PDF，请重试。");
    } finally {
      request.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!initialFile) return;
    const start = window.requestAnimationFrame(() => { void analyse(initialFile); });
    return () => window.cancelAnimationFrame(start);
  }, [analyse, initialFile]);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !preview || !title.trim() || !country || request.current) return;
    request.current = true;
    setBusy(true);
    setError("");
    try {
      setSaved(await workspaceRecordApi.saveCompliancePdf(file, {
        title: title.trim(),
        jurisdiction: country === generalMarket ? null : country,
        description: description.trim(),
      }));
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "资料未保存，请重试。");
    } finally {
      request.current = false;
      setBusy(false);
    }
  }

  return <section className={styles.chat} aria-labelledby={headingId}>
    <header className={styles.heading}>
      <div><p className={styles.scope}>临时对话</p><h2 id={headingId}>上传合规资料</h2></div>
      <Button tone="quiet" type="button" disabled={busy} onClick={onClose}>返回聊天</Button>
    </header>
    <div className={styles.messages} aria-label="合规资料对话">
      <p className={styles.reply}>请上传合规 PDF。我会读取适用市场，确认后保存到工作区资料。</p>
      {file && <p className={styles.mine}><Icon name="file" size={17} />{file.name}</p>}
      {busy && !preview && <p className={styles.reply} role="status">正在读取 PDF…</p>}
      {preview && !saved && <div className={styles.reply}>
        <p>{inferred
          ? `我从资料中识别到适用市场为${regionLabel(inferred.code)}。请核对后保存。`
          : "我无法从这份资料确定唯一的适用市场。它适用于哪个国家或地区？通用资料也可以直接选择。"}
        </p>
        {(inferred ?? preview.excerpt) && <details className={styles.excerpt}>
          <summary>查看 PDF 原文</summary>
          <p>第 {(inferred ?? preview.excerpt)?.page} 页</p>
          <blockquote>{(inferred ?? preview.excerpt)?.quote}</blockquote>
        </details>}
      </div>}
      {saved && <div className={styles.reply} role="status">
        <p>已将「{saved.title}」保存到工作区资料。</p>
        <Link href={`/compliance?q=${encodeURIComponent(saved.title)}#workspace`} prefetch={false}>查看工作区资料</Link>
      </div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
    {preview && !saved ? <form className={styles.review} onSubmit={event => void confirm(event)}>
      <label>资料标题<input className={fieldClass()} value={title} maxLength={255} required disabled={busy}
        onChange={event => setTitle(event.target.value)} /></label>
      <Dropdown label="适用国家/地区" value={country} options={markets} onChange={setCountry}
        searchable required disabled={busy} />
      <label>说明（可选）<textarea className={fieldClass()} value={description} rows={2} maxLength={1200} disabled={busy}
        onChange={event => setDescription(event.target.value)} /></label>
      <div className={styles.actions}>
        <Button tone="quiet" type="button" disabled={busy} onClick={() => fileInput.current?.click()}>更换 PDF</Button>
        <Button type="submit" disabled={busy || !country || !title.trim()}>{busy ? "正在保存…" : "确认保存"}</Button>
      </div>
    </form> : !saved && <div className={styles.actions}>
      {file && error && <Button type="button" tone="quiet" disabled={busy} onClick={() => void analyse(file)}>重试读取</Button>}
      <Button type="button" disabled={busy} onClick={() => fileInput.current?.click()}><Icon name="upload" size={16} />选择 PDF</Button>
    </div>}
    <input ref={fileInput} type="file" accept=".pdf,application/pdf" hidden aria-label="选择合规 PDF"
      onChange={event => {
        const selected = event.target.files?.[0];
        event.target.value = "";
        if (selected) void analyse(selected);
      }} />
  </section>;
}
