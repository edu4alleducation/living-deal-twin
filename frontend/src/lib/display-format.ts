const regionNames: Record<string, string> = {
  AU: "澳大利亚",
  CA: "加拿大",
  CN: "中国大陆",
  DE: "德国",
  ES: "西班牙",
  EU: "欧盟",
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
  TR: "土耳其",
  US: "美国",
  VN: "越南",
  XK: "科索沃",
};

const chinese = new Intl.DisplayNames(["zh-CN"], { type: "region", fallback: "none" });
const english = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const nonCountryCodes = new Set(["EZ", "QO", "XA", "XB", "ZZ"]);
let regionAliases: Map<string, string> | undefined;

export function regionCode(value: string | null | undefined) {
  const normalized = value?.trim().toUpperCase();
  if (!normalized) return undefined;
  if (/^[A-Z]{2}$/.test(normalized)) {
    const code = new Intl.Locale(`en-${normalized}`).region ?? normalized;
    return !nonCountryCodes.has(code) && english.of(code) ? code : undefined;
  }

  if (!regionAliases) {
    regionAliases = new Map();
    for (const first of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") for (const second of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const code = first + second;
      if (regionCode(code) !== code) continue;
      for (const name of [chinese.of(code), english.of(code), regionNames[code]]) {
        if (name) regionAliases.set(name.toUpperCase(), code);
      }
    }
    for (const code of Object.keys(regionNames)) {
      for (const name of [chinese.of(code), english.of(code), regionNames[code]]) {
        if (name) regionAliases.set(name.toUpperCase(), code);
      }
    }
    for (const alias of ["Mainland China", "China Mainland", "People's Republic of China", "PRC", "中华人民共和国"]) {
      regionAliases.set(alias.toUpperCase(), "CN");
    }
    for (const alias of ["USA", "United States of America"]) regionAliases.set(alias.toUpperCase(), "US");
    regionAliases.set("DEUTSCHLAND", "DE");
  }
  return regionAliases.get(normalized);
}

export function regionLabel(value: string | null | undefined) {
  if (!value?.trim()) return "未提供";
  const code = regionCode(value);
  return code ? regionNames[code] ?? chinese.of(code) ?? value : value;
}

export function regionFlag(value: string | null | undefined) {
  const code = regionCode(value);
  return code ? String.fromCodePoint(...Array.from(code, letter => 0x1F1E6 + letter.charCodeAt(0) - 65)) : undefined;
}

export function regionOptions() {
  return Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(
    65 + Math.floor(index / 26), 65 + index % 26,
  )).filter(code => regionCode(code) === code).map(code => ({
    value: code, label: regionLabel(code), flag: regionFlag(code),
    terms: [english.of(code) ?? code],
  })).sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
}

export function shortRecordId(value: string | null | undefined) {
  const normalized = value?.trim();
  if (!normalized) return "—";
  if (normalized.length <= 16) return normalized;
  return `${normalized.slice(0, 8)}…${normalized.slice(-4)}`;
}
