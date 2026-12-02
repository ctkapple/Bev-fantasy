const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);
const displayName = (entry, managerInfo) => managerInfo[entry.name.toLowerCase()]?.name || entry.name;
const percent = (rate) => `${(rate * 100).toFixed(1)}%`;

function rankRows(rows, metric) {
  rows.sort((a, b) => metric(b) - metric(a) || a.name.localeCompare(b.name));
  for (const [index, row] of rows.entries()) {
    const previous = rows[index - 1];
    row.rank = previous && metric(row) === metric(previous) ? previous.rank : index + 1;
  }
  return rows;
}

export function pickemResults(seasons, managerInfo) {
  return seasons.map((season) => {
    const weeks = [...new Set(season.entries.flatMap((entry) => Object.keys(entry.weekly).map(Number)))];
    weeks.sort((a, b) => b - a);
    const rows = season.entries.map((entry) => ({
      name: displayName(entry, managerInfo),
      total: sum(Object.values(entry.weekly)),
      scores: weeks.map((week) => entry.weekly[week] ?? "—"),
    }));
    rankRows(rows, (row) => row.total);
    return { ...season, weeks, rows, latestWeek: weeks[0] };
  });
}

export function pickemRankings(seasons, managerInfo, people) {
  const identities = new Map(Object.values(people).map((person) => [person.identities?.pickem, person]));
  const entrants = new Map();
  for (const season of seasons) {
    for (const entry of season.entries) {
      const name = displayName(entry, managerInfo);
      const person = identities.get(name);
      const row = entrants.get(entry.userId) || { name, avatar: person?.avatar, weeks: 0, correct: 0, games: 0 };
      for (const [week, correct] of Object.entries(entry.weekly)) {
        const games = season.gamesByWeek?.[week];
        if (!games) continue;
        row.weeks++;
        row.correct += correct;
        row.games += games;
      }
      entrants.set(entry.userId, row);
    }
  }
  const rows = [...entrants.values()].filter((row) => row.weeks).map((row) => {
    const accuracy = row.correct / row.games;
    const average = row.correct / row.weeks;
    return { ...row, accuracy, accuracyText: percent(accuracy), average, averageText: average.toFixed(2) };
  });
  const rafters = pickemResults(seasons, managerInfo)
    .filter((season) => season.complete && season.latestWeek)
    .flatMap((season) => season.rows.filter((row) => row.rank <= 2).map((row, _, all) => {
      const tied = all.some((finisher) => finisher !== row && finisher.rank === row.rank);
      return {
        year: season.year,
        name: row.name,
        avatar: identities.get(row.name)?.avatar,
        chip: identities.get(row.name)?.color,
        kind: row.rank === 1 ? "champion" : "runnerUp",
        label: row.rank === 1 ? (tied ? "Tied first" : "Champion") : (tied ? "Tied second" : "Runner-up"),
      };
    }));
  return { rows: rankRows(rows, (row) => row.accuracy), rafters };
}

function holders(rows, direction) {
  if (!rows.length) return [];
  const best = direction(...rows.map((row) => row.value));
  return rows.filter((row) => row.value === best);
}

export function pickemRecords(seasons, managerInfo) {
  const individual = [];
  const combined = [];
  const fieldGaps = [];
  const weeklyWins = new Map();

  for (const season of seasons) {
    for (const [week, games] of Object.entries(season.gamesByWeek || {})) {
      const entries = season.entries.filter((entry) => Number.isFinite(entry.weekly[week]));
      if (!entries.length || !games) continue;
      const when = `${season.year} · Week ${week}`;
      const allCorrect = sum(entries.map((entry) => entry.weekly[week]));
      const high = Math.max(...entries.map((entry) => entry.weekly[week]));
      for (const entry of entries) {
        const name = displayName(entry, managerInfo);
        const correct = entry.weekly[week];
        individual.push({ name, when, value: correct / games, detail: `${correct} of ${games} correct` });
        if (entries.length < 2) continue;
        const peers = entries.length - 1;
        const peerAverage = (allCorrect - correct) / peers;
        fieldGaps.push({
          name, when, value: (correct * entries.length - allCorrect) / peers,
          detail: `${correct} correct · other entries averaged ${peerAverage.toFixed(2)}`,
        });
        if (correct === high) {
          const wins = weeklyWins.get(entry.userId) || { name, value: 0, detail: "Includes tied weekly highs" };
          wins.value++;
          weeklyWins.set(entry.userId, wins);
        }
      }
      if (entries.length < 2) continue;
      const attempts = games * entries.length;
      combined.push({
        name: when, value: allCorrect / attempts,
        detail: `${allCorrect} of ${attempts} correct across ${entries.length} entries`,
      });
    }
  }

  const gapText = (value) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}`;
  const categories = [
    ["Most Accurate Week", "target", individual, Math.max, percent],
    ["Least Accurate Week", "snowflake", individual, Math.min, percent],
    ["Best Combined Week", "flame", combined, Math.max, percent],
    ["Worst Combined Week", "thermometer-snowflake", combined, Math.min, percent],
    ["Farthest Ahead of the Field", "arrow-up-right", fieldGaps.filter((row) => row.value > 0), Math.max, gapText],
    ["Farthest Behind the Field", "arrow-down-right", fieldGaps.filter((row) => row.value < 0), Math.min, gapText],
    ["Most Weekly Wins", "trophy", [...weeklyWins.values()], Math.max, String],
  ];
  return categories.map(([title, icon, rows, direction, format]) => ({
    title, icon,
    rows: holders(rows, direction).map((row) => ({ ...row, displayValue: format(row.value) })),
  }));
}
