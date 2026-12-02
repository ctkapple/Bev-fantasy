// Sleeper assigns Chopped rosters distinct matchup IDs and keeps emitting
// rows after elimination. Use its elimination and winner fields for results.
export function buildChoppedSeason(config, league, { users, rosters, matchups, transactions, picks, nflPlayers }) {
  const season = league.season;
  const managers = {};
  const byRoster = new Map();
  const rosterTotals = new Map();
  const usersById = new Map(users.map((user) => [user.user_id, user]));
  const draftPlayers = new Map(picks.map((pick) => [pick.player_id, pick.metadata]));
  const player = (id) => {
    const info = nflPlayers[id] || draftPlayers.get(id);
    return {
      id,
      name: info?.full_name || [info?.first_name, info?.last_name].filter(Boolean).join(" ") || id,
      position: info?.position || "NA",
    };
  };

  for (const roster of rosters) {
    const user = usersById.get(roster.owner_id);
    const username = user?.display_name || "Roster " + roster.roster_id;
    const profile = config.managerInfoMap?.[username.toLowerCase()];
    const userId = roster.owner_id || "roster-" + roster.roster_id;
    const eliminated = Number(roster.settings.eliminated) || null;
    const manager = {
      userId,
      displayName: profile?.name || username,
      avatar: profile?.avatar || (user?.avatar ? "https://sleepercdn.com/avatars/" + user.avatar : "https://placehold.co/48x48/1f2937/a0aec0?text=%F0%9F%8F%88"),
      rosterId: roster.roster_id,
      eliminated,
      claims: 0,
      sent: 0,
      received: 0,
    };
    managers[userId] = manager;
    byRoster.set(roster.roster_id, manager);
    if (typeof roster.settings.fpts === "number") {
      rosterTotals.set(roster.roster_id, roster.settings.fpts + (roster.settings.fpts_decimal ?? 0) / 100);
    }
  }

  const winner = byRoster.get(Number(league.metadata?.latest_league_winner_roster_id));
  const lastWeek = Number(league.settings.last_scored_leg);
  if (!winner || !lastWeek) throw new Error("Missing Chopped winner or final week for " + season);

  const weeks = Object.entries(matchups).map(([leg, scores]) => {
    const week = Number(leg);
    const entries = scores.flatMap((score) => {
      const manager = byRoster.get(score.roster_id);
      if (!manager || (manager.eliminated && manager.eliminated < week)) return [];
      return [{
        manager,
        score: score.custom_points ?? score.points,
        lineup: (score.starters || []).map((id, index) => ({
          ...(id !== "0" ? player(id) : { id, name: "Empty slot", position: "NA" }),
          score: score.starters_points?.[index] ?? score.players_points?.[id] ?? 0,
        })),
      }];
    }).sort((a, b) => a.score - b.score || Number(a.manager.eliminated !== week) - Number(b.manager.eliminated !== week));
    const cut = entries.find((entry) => entry.manager.eliminated === week);
    const safe = entries.find((entry) => entry.manager.eliminated !== week);
    return { week, entries, cut, safe, margin: cut && safe ? Number((safe.score - cut.score).toFixed(2)) : null, groups: [], transfers: [] };
  });
  const final = weeks.find(({ week }) => week === lastWeek);
  const champ = final?.entries.find((entry) => entry.manager === winner);
  if (!champ || !final.cut) throw new Error("Missing Final Chop scores for " + season);

  const releases = new Map();
  const latestRelease = new Map();
  const byWeek = new Map(weeks.map((week) => [week.week, week]));
  const allGroups = new Map();
  const moves = Object.values(transactions).flat().sort((a, b) => a.status_updated - b.status_updated);
  for (const move of moves) {
    const week = byWeek.get(move.leg);
    if (!week) continue;
    if (move.type === "chopped" && move.status === "complete") {
      const manager = byRoster.get(move.roster_ids[0]);
      if (!manager) continue;
      const released = Object.keys(move.drops || {}).map((id) => ({ ...player(id), week: week.week }));
      releases.set(manager.userId, released);
      for (const entry of released) latestRelease.set(entry.id, entry);
    }
    if (move.status === "complete") {
      for (const transfer of move.waiver_budget || []) {
        const sender = byRoster.get(transfer.sender);
        const receiver = byRoster.get(transfer.receiver);
        if (!sender || !receiver) continue;
        sender.sent += transfer.amount;
        receiver.received += transfer.amount;
        week.transfers.push({ sender: sender.displayName, receiver: receiver.displayName, amount: transfer.amount });
      }
    }
    const isWaiver = move.type === "waiver";
    if (isWaiver ? !["complete", "failed"].includes(move.status) : move.type !== "free_agent" || move.status !== "complete") continue;
    for (const [id, rosterId] of Object.entries(move.adds || {})) {
      const manager = byRoster.get(rosterId);
      if (!manager) continue;
      const amount = isWaiver ? move.settings?.waiver_bid ?? null : null;
      const won = move.status === "complete";
      const release = latestRelease.get(id);
      if (won && release && !release.claimedBy) {
        release.claimedBy = manager.displayName;
        release.claimedWeek = week.week;
        release.amount = amount;
      }
      if (won && amount !== null) manager.claims += amount;

      // Group claims on a player for the same processing batch. Free-agent
      // pickups have their own row even if there were waiver attempts earlier.
      const batch = isWaiver ? Math.floor(move.status_updated / 60000) : move.transaction_id;
      const key = [week.week, id, batch].join(":");
      if (!allGroups.has(key)) {
        const group = { player: player(id), entries: [] };
        allGroups.set(key, group);
        week.groups.push(group);
      }
      allGroups.get(key).entries.push({ manager, amount, won, isWaiver });
    }
  }

  const standings = Object.values(managers)
    .sort((a, b) => (b.eliminated ?? Infinity) - (a.eliminated ?? Infinity))
    .map((manager) => {
      const last = byWeek.get(manager.eliminated || lastWeek);
      // Sleeper's Graveyard displays season points per active game.
      const results = weeks.flatMap(({ week, entries, cut }) => {
        const entry = entries.find((item) => item.manager === manager);
        if (!entry) return [];
        return [{
          week,
          score: entry.score,
          rank: entries.filter((item) => item.score > entry.score).length + 1,
          fieldSize: entries.length,
          margin: cut ? Number((entry.score - cut.score).toFixed(2)) : null,
        }];
      });
      const total = rosterTotals.get(manager.rosterId) ?? results.reduce((sum, entry) => sum + entry.score, 0);
      return {
        manager,
        last: last?.entries.find((entry) => entry.manager === manager),
        pointsPerGame: results.length ? total / results.length : null,
        pointsFor: total,
        bestScore: results.length ? Math.max(...results.map((entry) => entry.score)) : null,
        results,
        survivedWith: manager.eliminated ? last?.safe : null,
        released: releases.get(manager.userId) || [],
      };
    });
  const draft = picks.map((pick) => ({
    pick: pick.pick_no,
    round: pick.round,
    player: player(pick.player_id),
    manager: byRoster.get(pick.roster_id),
  }));
  const championship = {
    winnerId: winner.userId,
    loserId: final.cut.manager.userId,
    winnerScore: champ.score,
    loserScore: final.cut.score,
    winnerRoster: champ.lineup,
    loserRoster: final.cut.lineup,
  };
  return { season, managers, championship, lastWeek, weeks, standings, draft, budget: league.settings.waiver_budget };
}

// Adapt the Chopped history to the existing Earnings and Records templates.
export function aggregateChopped(history) {
  const managers = {};
  const trophyCase = { champions: [], runnerUps: [] };
  const records = { highest: [], lowest: [], starters: [], closest: [], widest: [], leaders: [], bids: [], finishes: [] };
  for (const { season, standings, weeks, championship } of history) {
    for (const [kind, id] of [["champions", championship.winnerId], ["runnerUps", championship.loserId]]) {
      const { manager } = standings.find((entry) => entry.manager.userId === id);
      trophyCase[kind].push({ displayName: manager.displayName, avatar: manager.avatar, years: [season] });
    }
    for (const [index, { manager }] of standings.entries()) {
      managers[manager.userId] = {
        ...manager,
        yearlyStandings: [...(managers[manager.userId]?.yearlyStandings || []), { year: season, rank: index + 1 }],
      };
      records.finishes.push({ manager, value: index + 1, context: season });
    }
    const leaders = new Map();
    for (const { week, entries, cut, safe, margin, groups } of weeks) {
      const context = season + ", Wk " + week;
      const best = Math.max(...entries.map(({ score }) => score));
      for (const entry of entries) {
        const row = { manager: entry.manager, value: entry.score, context };
        records.highest.push(row);
        records.lowest.push(row);
        if (entry.score === best) leaders.set(entry.manager, (leaders.get(entry.manager) || 0) + 1);
        for (const starter of entry.lineup) {
          if (starter.id !== "0") records.starters.push({ manager: entry.manager, player: starter, value: starter.score, context });
        }
      }
      if (cut && safe) {
        records.closest.push({ manager: safe.manager, value: margin, context: context + " · ahead of " + cut.manager.displayName });
        records.widest.push({ manager: cut.manager, value: margin, context: context + " · behind " + safe.manager.displayName });
      }
      for (const group of groups) {
        for (const bid of group.entries) {
          if (bid.won && bid.amount > 0) records.bids.push({ manager: bid.manager, value: bid.amount, context: group.player.name + " · " + context });
        }
      }
    }
    for (const [manager, value] of leaders) records.leaders.push({ manager, value, context: season });
  }
  for (const [key, rows] of Object.entries(records)) {
    const ascending = ["lowest", "closest", "finishes"].includes(key);
    rows.sort((a, b) => ascending ? a.value - b.value : b.value - a.value);
    records[key] = rows.slice(0, 5);
  }
  return {
    seasons: history.map(({ season }) => season),
    managers,
    trophyCase,
    reigningChampionId: history.at(-1)?.championship.winnerId,
    choppedRecords: records,
  };
}
