type DeadlineTone = "overdue" | "today" | "upcoming" | "none";

function calendarDay(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== value
  )
    return null;
  return time / 86_400_000;
}

export function deadlineState(
  date: string | null,
  today: string,
): {
  label: string;
  tone: DeadlineTone;
  days: number | null;
} {
  const due = calendarDay(date);
  const current = calendarDay(today);
  if (due === null || current === null)
    return { label: "未设截止日期", tone: "none", days: null };
  const days = due - current;
  if (days < 0) return { label: `已逾期 ${-days} 天`, tone: "overdue", days };
  if (days === 0) return { label: "今天到期", tone: "today", days };
  return {
    label: days === 1 ? "明天到期" : `${days} 天后到期`,
    tone: "upcoming",
    days,
  };
}
