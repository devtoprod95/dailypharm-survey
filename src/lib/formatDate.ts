// 화면에 표시하는 시각 형식을 한 곳에서 정한다. 예: 26년12월09일 17:03:16

const pad = (n: number) => String(n).padStart(2, "0");

/** Firestore Timestamp / Date 를 Date 로 바꾼다. 값이 없거나 변환할 수 없으면 null */
function toDate(v: unknown): Date | null {
  if (!v) return null;
  if (v instanceof Date) return v;
  const t = (v as { toDate?: () => Date }).toDate;
  return typeof t === "function" ? t.call(v) : null;
}

/** 00년00월00일 */
export function formatDate(v: unknown): string {
  const d = toDate(v);
  return d ? `${pad(d.getFullYear() % 100)}년${pad(d.getMonth() + 1)}월${pad(d.getDate())}일` : "";
}

/** 시:분:초 */
export function formatTime(v: unknown): string {
  const d = toDate(v);
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : "";
}

/** 00년00월00일 시:분:초 (값이 없으면 fallback) */
export function formatDateTime(v: unknown, fallback = "-"): string {
  const d = toDate(v);
  return d ? `${formatDate(d)} ${formatTime(d)}` : fallback;
}
