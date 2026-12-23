export function eventDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export function eventCost(amount: number, locale: string, digits = 4): string {
  const belowMinimum = amount > 0 && amount < 10 ** -digits;
  const value = belowMinimum ? 10 ** -digits : amount;
  return (
    (belowMinimum ? '<$' : '$') +
    value.toLocaleString(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
  );
}
