// Shop closes at 18:30 IST. A saved historical closing can only be corrected
// after an Admin has explicitly reopened it; today's reopened row still uses the clock.
export const DAY_CLOSE_HOUR_IST = 18;
export const DAY_CLOSE_MINUTE_IST = 30;
const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

export function getDayCloseSchedule(dateKey: string, existing?: { status?: string; stockSnapshotVersion?: number | null } | null, now = new Date()) {
  const serverNowMs = now.getTime();
  const todayKey = new Date(serverNowMs + IST_OFFSET_MS).toISOString().slice(0, 10);
  const dayStart = Date.parse(dateKey + 'T00:00:00.000Z') - IST_OFFSET_MS;
  const opensAtMs = dayStart + (DAY_CLOSE_HOUR_IST * 60 + DAY_CLOSE_MINUTE_IST) * 60_000;
  const closesAtMs = dayStart + DAY_MS;
  const historicalCorrection = dateKey < todayKey && existing?.status === 'reopened' && existing.stockSnapshotVersion === 1;
  return {
    serverNowMs,
    opensAtMs,
    closesAtMs,
    historicalCorrection,
    canSubmit: historicalCorrection || (dateKey === todayKey && serverNowMs >= opensAtMs && serverNowMs < closesAtMs),
  };
}
