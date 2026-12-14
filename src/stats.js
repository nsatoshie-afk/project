// stats.js — daily PnL journal: per-day results, streak, wallet growth.
// Same logic as the Railway version.

function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function dayLabel(ts) {
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function buildDailyBreakdown(history) {
  const byDay = {};
  for (const h of history) {
    const key = dayKey(h.closedAt);
    if (!byDay[key]) {
      byDay[key] = { dayKey: key, dayLabel: dayLabel(h.closedAt), trades: 0, pnlSol: 0, wins: 0, losses: 0 };
    }
    byDay[key].trades += 1;
    byDay[key].pnlSol += h.pnlSol;
    if (h.pnlSol >= 0) byDay[key].wins += 1;
    else byDay[key].losses += 1;
  }
  return Object.values(byDay).sort((a, b) => (a.dayKey > b.dayKey ? 1 : -1));
}

export function currentStreak(history) {
  if (history.length === 0) return { count: 0, type: 'none' };
  const sorted = [...history].sort((a, b) => b.closedAt - a.closedAt);
  const lastIsWin = sorted[0].pnlSol >= 0;
  let count = 0;
  for (const h of sorted) {
    if (h.pnlSol >= 0 === lastIsWin) count++;
    else break;
  }
  return { count, type: lastIsWin ? 'win' : 'loss' };
}

export function buildEquityCurve(history, startingBalance) {
  let running = startingBalance;
  return buildDailyBreakdown(history).map((d) => {
    running += d.pnlSol;
    return { ...d, walletAfter: running, pctFromStart: ((running - startingBalance) / startingBalance) * 100 };
  });
}
