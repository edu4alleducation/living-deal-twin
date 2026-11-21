export type MarketGroup = "eu" | "eea" | "cefta" | "europe" | "asean" | "asia" | "america";

type MarketSeed = readonly [code: string, numeric: string, group: MarketGroup, center?: readonly [number, number]];
const seeds: MarketSeed[] = [
  ["AT","040","eu"], ["BE","056","eu"], ["BG","100","eu"], ["HR","191","eu"],
  ["CY","196","eu"], ["CZ","203","eu"], ["DK","208","eu"], ["EE","233","eu"],
  ["FI","246","eu"], ["FR","250","eu",[2,46.6]], ["DE","276","eu",[10.4,51.1]], ["GR","300","eu"],
  ["HU","348","eu"], ["IE","372","eu"], ["IT","380","eu"], ["LV","428","eu"],
  ["LT","440","eu"], ["LU","442","eu",[6.13,49.61]], ["MT","470","eu",[14.45,35.89]], ["NL","528","eu"],
  ["PL","616","eu"], ["PT","620","eu"], ["RO","642","eu"], ["SK","703","eu"],
  ["SI","705","eu"], ["ES","724","eu"], ["SE","752","eu"],
  ["IS","352","eea"], ["LI","438","eea",[9.55,47.16]], ["NO","578","eea",[13,64]],
  ["AL","008","cefta"], ["BA","070","cefta"], ["XK","-99","cefta",[20.9,42.6]], ["MD","498","cefta"],
  ["ME","499","cefta"], ["MK","807","cefta"], ["RS","688","cefta"],
  ["AD","020","europe",[1.52,42.51]], ["AM","051","europe"], ["AZ","031","europe"],
  ["BY","112","europe"], ["GE","268","europe"], ["KZ","398","europe"],
  ["MC","492","europe",[7.42,43.74]], ["RU","643","europe",[37.62,55.75]],
  ["SM","674","europe",[12.46,43.94]], ["CH","756","europe"], ["TR","792","europe"],
  ["UA","804","europe"], ["GB","826","europe",[-2.5,54]], ["VA","336","europe",[12.45,41.90]],
  ["BN","096","asean",[114.74,4.54]], ["KH","116","asean"], ["ID","360","asean",[117,-3]],
  ["LA","418","asean"], ["MY","458","asean",[102,4.2]], ["MM","104","asean"], ["PH","608","asean",[122,12]],
  ["SG","702","asean",[103.82,1.35]], ["TH","764","asean"], ["TL","626","asean",[125.73,-8.87]], ["VN","704","asean"],
  ["CN","156","asia",[104,35]], ["HK","344","asia",[114.17,22.32]], ["MO","446","asia",[113.55,22.19]],
  ["US","840","america",[-99,39]],
];

const chinese = new Intl.DisplayNames(["zh-CN"], { type: "region" });
const english = new Intl.DisplayNames(["en"], { type: "region" });
const names: Record<string, string> = { HK: "中国香港", MO: "中国澳门", XK: "科索沃", TR: "土耳其" };
const aliases: Record<string, string[]> = {
  US: ["USA", "United States of America"], GB: ["UK", "Great Britain", "英格兰", "英国"],
  HK: ["Hongkong"], MO: ["Macau"], CZ: ["Czech Republic"], TR: ["Turkey"],
  LA: ["Laos", "Lao PDR"], MM: ["Burma"], TL: ["East Timor"], VA: ["Vatican"],
};

export const markets = seeds.map(([code, numeric, group, center]) => ({
  code, numeric, group, center,
  name: names[code] ?? chinese.of(code) ?? code,
  english: english.of(code) ?? code,
  aliases: aliases[code] ?? [],
}));
export type Market = typeof markets[number];

export const homeMarket = markets.find((market) => market.code === "DE")!;
export const groupLabels: Record<MarketGroup, string> = {
  eu: "欧洲 · 欧盟", eea: "欧洲 · 欧洲经济区", cefta: "欧洲", europe: "欧洲",
  asean: "东盟", asia: "亚洲", america: "北美洲",
};
