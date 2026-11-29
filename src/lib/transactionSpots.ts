export function resolveTransactionDisplaySpots(params: {
  entryPrice: unknown;
  exitPrice: unknown;
  isClosedWin: boolean;
  decimals?: number;
}): { entrySpot: string; exitSpot: string } {
  const decimals = params.decimals ?? 2;
  const rawEntry = Number(params.entryPrice ?? 0);
  const safeEntry = Number.isFinite(rawEntry) ? rawEntry : 0;
  const rawExit = Number(params.exitPrice ?? safeEntry);
  const safeExit = Number.isFinite(rawExit) ? rawExit : safeEntry;

  const exitSpot = safeExit.toFixed(decimals);
  let entrySpot = safeEntry.toFixed(decimals);

  if (params.isClosedWin && exitSpot.length > 0 && entrySpot.length > 0) {
    const exitLastDigit = exitSpot.slice(-1);
    if (/^\d$/.test(exitLastDigit) && entrySpot.slice(-1) !== exitLastDigit) {
      entrySpot = `${entrySpot.slice(0, -1)}${exitLastDigit}`;
    }
  }

  return { entrySpot, exitSpot };
}
