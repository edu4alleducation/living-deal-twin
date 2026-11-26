const regionNames: Record<string, string> = {
  AU: "澳大利亚",
  CA: "加拿大",
  CN: "中国",
  DE: "德国",
  ES: "西班牙",
  FR: "法国",
  GB: "英国",
  HK: "中国香港",
  ID: "印度尼西亚",
  IN: "印度",
  IT: "意大利",
  JP: "日本",
  KR: "韩国",
  MO: "中国澳门",
  MY: "马来西亚",
  NL: "荷兰",
  SE: "瑞典",
  SG: "新加坡",
  TH: "泰国",
  US: "美国",
  VN: "越南",
  AUSTRALIA: "澳大利亚",
  CANADA: "加拿大",
  CHINA: "中国",
  FRANCE: "法国",
  GERMANY: "德国",
  "HONG KONG": "中国香港",
  INDIA: "印度",
  INDONESIA: "印度尼西亚",
  ITALY: "意大利",
  JAPAN: "日本",
  MALAYSIA: "马来西亚",
  NETHERLANDS: "荷兰",
  SINGAPORE: "新加坡",
  "SOUTH KOREA": "韩国",
  SPAIN: "西班牙",
  SWEDEN: "瑞典",
  THAILAND: "泰国",
  "UNITED KINGDOM": "英国",
  "UNITED STATES": "美国",
  VIETNAM: "越南",
};

export function regionLabel(value: string | null | undefined) {
  const normalized = value?.trim();
  if (!normalized) return "未提供";
  const upper = normalized.toUpperCase();
  if (regionNames[upper]) return regionNames[upper];
  if (/^[A-Z]{2}$/.test(upper)) {
    try {
      const label = new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(upper);
      return label && label !== upper && label !== "未知地区" ? label : value;
    } catch {
      return value;
    }
  }
  return value;
}

export function shortRecordId(value: string | null | undefined) {
  const normalized = value?.trim();
  if (!normalized) return "—";
  if (normalized.length <= 16) return normalized;
  return `${normalized.slice(0, 8)}…${normalized.slice(-4)}`;
}
