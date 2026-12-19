// Human friendly formatting helpers.

const KB = 1024;
const UNITS = ["Б", "КБ", "МБ", "ГБ", "ТБ", "ПБ"];

export function formatBytes(bytes, { precise = false } = {}) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return "—";
  let value = Math.max(0, Number(bytes));
  if (value < KB) return `${Math.round(value)} Б`;
  let unit = 0;
  while (value >= KB && unit < UNITS.length - 1) {
    value /= KB;
    unit += 1;
  }
  let digits;
  if (precise) {
    digits = value < 10 ? 2 : value < 100 ? 1 : 0;
  } else {
    digits = value < 10 ? 1 : value < 100 ? 1 : 0;
    if (value >= 100) digits = 0;
  }
  const num = value.toLocaleString("ru-RU", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${num}\u00a0${UNITS[unit]}`;
}

export function plural(n, forms) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (last > 1 && last < 5) return forms[1];
  if (last === 1) return forms[0];
  return forms[2];
}

export function formatCount(n, forms) {
  return `${n.toLocaleString("ru-RU")} ${plural(n, forms)}`;
}

export function formatDateTime(iso, { short = false } = {}) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    const opts = short
      ? { day: "2-digit", month: "short", year: "numeric" }
      : {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        };
    return new Intl.DateTimeFormat("ru-RU", opts).format(d).replace(" г.", "");
  } catch {
    return d.toLocaleString("ru-RU");
  }
}

export function formatShortDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "short",
      ...(sameYear ? {} : { year: "numeric" }),
    })
      .format(d)
      .replace(" г.", "");
  } catch {
    return d.toLocaleDateString("ru-RU");
  }
}

export function truncateMiddle(text, max = 42) {
  if (!text || text.length <= max) return text || "";
  const keep = max - 1;
  const head = Math.ceil(keep * 0.62);
  const tail = keep - head;
  return `${text.slice(0, head)}…${text.slice(-tail)}`;
}
