export function buildChoppedFaab(season) {
  if (!season) return null;

  const managers = season.standings.map(({ manager }) => ({ manager, history: [] }))
    .sort((a, b) => b.manager.claims - a.manager.claims || a.manager.displayName.localeCompare(b.manager.displayName));
  const histories = new Map(managers.map(({ manager, history }) => [manager.userId, history]));
  const maxSpent = Math.max(1, ...managers.map(({ manager }) => manager.claims));
  for (const row of managers) row.bar = 100 * row.manager.claims / maxSpent;

  const pickups = new Map();
  let highestBid = null;
  let mostContested = null;
  const weeks = season.weeks.map(({ week, groups, transfers }) => {
    const claims = groups.map(({ player, entries }) => {
      const maxBid = Math.max(0, ...entries.map(({ amount }) => amount ?? 0));
      const bids = entries.map((entry) => ({
        ...entry,
        bar: maxBid ? 100 * (entry.amount ?? 0) / maxBid : 0,
      })).sort((a, b) => Number(b.won) - Number(a.won) || (b.amount ?? -1) - (a.amount ?? -1));
      const winner = bids.find((bid) => bid.won);
      const unsuccessful = bids.filter((bid) => !bid.won);
      if (entries[0]?.isWaiver && (!mostContested || bids.length > mostContested.count)) {
        mostContested = { player, week, count: bids.length };
      }
      for (const entry of entries) {
        histories.get(entry.manager.userId)?.push({ ...entry, player, week });
        if (entry.won) {
          const row = pickups.get(player.id) || { player, count: 0 };
          row.count += 1;
          pickups.set(player.id, row);
        }
        if (entry.isWaiver && entry.amount != null && (!highestBid || entry.amount > highestBid.amount)) {
          highestBid = { ...entry, player, week };
        }
      }
      return { player, bids, winner, unsuccessful, maxBid };
    });
    const featured = claims.filter(({ winner }) => winner?.isWaiver && winner.amount != null)
      .sort((a, b) => b.winner.amount - a.winner.amount)[0];
    return {
      week,
      transfers,
      featured,
      claims: claims.filter((claim) => claim !== featured)
        .sort((a, b) => b.maxBid - a.maxBid || b.bids.length - a.bids.length),
    };
  }).reverse();
  const mostPickedUp = Math.max(0, ...Array.from(pickups.values(), ({ count }) => count));
  const pickupLeaders = [...pickups.values()]
    .filter(({ count }) => count === mostPickedUp)
    .sort((a, b) => a.player.name.localeCompare(b.player.name));

  return {
    highestBid,
    mostContested,
    mostPickedUp,
    pickupLeaders,
    managers,
    weeks,
    transferred: weeks.flatMap(({ week, transfers }) => transfers.map((transfer) => ({ ...transfer, week }))),
    defaultWeek: highestBid?.week ?? weeks[0]?.week,
  };
}
