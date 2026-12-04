"use client";

import { useEffect, useState } from "react";
import { productApi } from "@/lib/product-api/client";

export function SourceExcerpt(props: { quote?: string | null; translation?: string | null; language?: string | null; className?: string }) {
  return <Excerpt key={`${props.quote}:${props.translation}:${props.language}`} {...props} />;
}

function Excerpt({ quote, translation, language, className }: Parameters<typeof SourceExcerpt>[0]) {
  const [original, setOriginal] = useState(false);
  const [result, setResult] = useState(translation);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const foreign = Boolean(quote && quote.length <= 6000 && (translation || (language && language !== "und"
    ? !/^zh(?:[-_]|$)/i.test(language)
    : /\p{Letter}{3,}/u.test(quote) && !/\p{Script=Han}/u.test(quote))));
  useEffect(() => {
    if (!foreign || !quote || translation) return;
    let current = true;
    void productApi.translateSource(quote).then(value => {
      if (current) setResult(value.translation_zh);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [foreign, quote, translation, attempt]);
  const chinese = result && !original;
  if (foreign && !result && !failed) return <span role="status" className="text-xs text-slate-300">正在翻译…</span>;
  return <>
    <span className="text-xs font-semibold text-slate-300">{chinese ? "中文译文" : "原文摘录"}</span>
    <blockquote className={className}>{chinese ? result : quote || "原文摘录未提供。"}</blockquote>
    {result && quote ? <button type="button" className="text-sm text-sky-300 underline" onClick={() => setOriginal(value => !value)}>
      {original ? "查看中文译文" : "查看原文"}
    </button> : null}
    {failed && !result && <button type="button" className="text-sm text-sky-300 underline" onClick={() => {
        setFailed(false);
        setAttempt(value => value + 1);
      }}>重试翻译</button>}
  </>;
}
