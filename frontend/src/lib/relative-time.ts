const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const exactFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
  hourCycle: "h23",
});

function parsedTime(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

export function relativeUpdateLabel(value: string, now: number): string {
  const timestamp = parsedTime(value);
  if (timestamp === undefined) return "—";

  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < minute) return "刚刚";

  const minutes = Math.floor(elapsed / minute);
  if (minutes < 60) return `${minutes} 分钟前`;

  const hours = Math.floor(elapsed / hour);
  if (hours < 24) return `${hours} 小时前`;

  return `${Math.floor(elapsed / day)} 天前`;
}

export function exactUpdateLabel(value: string): string | undefined {
  const timestamp = parsedTime(value);
  return timestamp === undefined ? undefined : exactFormatter.format(new Date(timestamp));
}
