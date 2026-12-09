// Turns a week's PlayHQ scorecards into the four Top 5 lists: batting, bowling, partnerships and
// fielding. Pure — no fetching — so it can be run against saved scorecards.

const PRIVATE = "********";

/** People who have asked to be left off the cards (excluded.json); shown as "Private player". */
let excluded = new Set();
export function setExcluded(names) {
  excluded = new Set(names.map((n) => n.trim().toLowerCase()));
}

/** "Old Ignatians (Trundlers) A1" → "Old Ignatians (Trundlers)". */
export function clubName(teamName) {
  return teamName.replace(/\s+(\d(st|nd|rd|th)|[A-Z]\d)$/, "");
}

/** "A One Day Grade" → "A1"; "1st Grade" stays as it is. */
export function gradeLabel(gradeName) {
  const oneDay = gradeName.match(/^([A-Z]) One Day Grade$/);
  return oneDay ? `${oneDay[1]}1` : gradeName;
}

function ordinal(n) {
  const s = ["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? "th";
  return `${n}${s}`;
}

function oversText(overs) {
  return Number.isInteger(overs) ? String(overs) : overs.toFixed(1);
}

/** 7.3 overs as 45 balls, for comparing. */
function balls(overs) {
  const whole = Math.floor(overs + 1e-9);
  return whole * 6 + Math.round((overs - whole) * 10);
}

/** Every innings in the week's scorecards, with the context each card line needs. */
function inningsOf(cards) {
  const out = [];
  for (const card of cards) {
    for (const inn of card.innings ?? []) {
      const bat = card.teams.find((t) => t.id === inn.battingTeamId);
      const bowl = card.teams.find((t) => t.id !== inn.battingTeamId);
      if (!bat || !bowl) continue;
      const fullName = (team) => {
        const byId = new Map((team.players ?? []).map((p) => [p.participantId, p]));
        return (id, short) => {
          const name = short === PRIVATE ? PRIVATE : (byId.get(id)?.name ?? short);
          return name === PRIVATE || !name || excluded.has(name.toLowerCase()) ? "Private player" : name;
        };
      };
      const keepers = new Set(
        (bowl.players ?? [])
          .filter((p) => (p.roles ?? []).some((r) => String(r.name ?? r).toLowerCase().includes("keeper")))
          .map((p) => p.participantId),
      );
      const grade = gradeLabel(card.grade?.name ?? "");
      out.push({
        inn,
        matchId: card.id,
        batting: {
          club: clubName(bat.displayName),
          match: `${grade} v ${clubName(bowl.displayName)}`,
          logo: bat.owningOrganisation?.logoUrl ?? null,
          name: fullName(bat),
        },
        bowling: {
          club: clubName(bowl.displayName),
          match: `${grade} v ${clubName(bat.displayName)}`,
          logo: bowl.owningOrganisation?.logoUrl ?? null,
          name: fullName(bowl),
          keepers,
        },
      });
    }
  }
  return out;
}

/**
 * The top five by `key` (compared element by element, higher first), then `tiebreak` to order
 * equals. Ranks are shared between equals ("=1"). A sixth line is kept when it is level with the
 * fifth. When two or more more are level with the fifth, everyone on the fifth's figure goes into
 * one shared row instead (with `members`), so nobody level is left off for want of room.
 */
function topFive(items, key, tiebreak = () => 0) {
  const cmp = (a, b) => {
    const ka = key(a), kb = key(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return 0;
  };
  const sorted = [...items].sort((a, b) => cmp(a, b) || tiebreak(a, b));
  const ranked = (x) => {
    const first = sorted.findIndex((y) => cmp(x, y) === 0);
    const level = sorted.filter((y) => cmp(x, y) === 0).length > 1;
    return { ...x, rank: `${level ? "=" : ""}${first + 1}` };
  };
  const fifth = sorted[4];
  const levelWithFifth = fifth ? sorted.slice(5).filter((x) => cmp(x, fifth) === 0).length : 0;
  if (levelWithFifth <= 1) return { rows: sorted.slice(0, 5 + levelWithFifth).map(ranked) };

  const start = sorted.findIndex((y) => cmp(y, fifth) === 0);
  const members = sorted.filter((y) => cmp(y, fifth) === 0).map(ranked);
  const same = (k) => (members.every((m) => m[k] === members[0][k]) ? members[0][k] : null);
  return {
    rows: [
      ...sorted.slice(0, start).map(ranked),
      {
        rank: members[0].rank,
        big: same("big") ?? members[0].big.replace(/\*$/, ""),
        small: same("small") ?? same("unit") ?? "",
        members,
      },
    ],
  };
}

export function batting(cards) {
  const items = [];
  for (const { inn, batting: side } of inningsOf(cards)) {
    for (const b of inn.batting ?? []) {
      if (/did not bat/i.test(b.dismissalType ?? "") || b.runsScored == null) continue;
      const notOut = /not out/i.test(b.dismissalType ?? "") || /retired/i.test(b.dismissalType ?? "");
      items.push({
        names: [side.name(b.participantId, b.playerShortName)],
        big: `${b.runsScored}${notOut ? "*" : ""}`,
        small: b.ballsFaced > 0 ? `${b.ballsFaced} balls` : "",
        club: side.club,
        match: side.match,
        logo: side.logo,
        runs: b.runsScored,
        notOut,
        balls: b.ballsFaced > 0 ? b.ballsFaced : 999,
      });
    }
  }
  return topFive(items, (x) => [x.runs, x.notOut ? 1 : 0], (a, b) => a.balls - b.balls);
}

/** The bowler a dismissal is credited to, from text like "c: S Cook b: A Deller" or "lbw: L Willis". */
function creditedBowler(text) {
  return /(?:^|\s)(?:b|lbw|c&b):\s*([^:]*?)\s*$/.exec(text ?? "")?.[1] || null;
}

/**
 * Hat-tricks, as the scorer recorded them in the bowling figures (PlayHQ's `hatTricks`; it is
 * filled in whether or not the match was scored ball by ball). Where the dismissals name their
 * bowlers, the fall of wickets must show three wickets in a row credited to the bowler, or the
 * hat-trick is left out and listed in `doubts`. Where they do not, it is kept and listed for
 * checking, as the scorecard cannot confirm it.
 */
export function hatTricks(cards) {
  const items = [];
  const doubts = [];
  for (const { inn, matchId, bowling: side } of inningsOf(cards)) {
    for (const b of inn.bowling ?? []) {
      if (!(b.hatTricks > 0)) continue;
      const name = side.name(b.participantId, b.playerShortName);
      const what = `${name} (${side.club}, ${side.match}), ${b.wicketsTaken}/${b.runsConceded}`;
      const byId = new Map((inn.batting ?? []).map((x) => [x.participantId, x]));
      const credits = [...(inn.fallOfWickets ?? [])]
        .sort((x, y) => x.order - y.order)
        .map((fw) => creditedBowler(byId.get(fw.participantId)?.dismissalText));
      let run = 0;
      let best = 0;
      for (const c of credits) best = Math.max(best, (run = c === b.playerShortName ? run + 1 : 0));
      if (b.wicketsTaken < 3 || (credits.some(Boolean) && best < 3)) {
        doubts.push(`Hat-trick left out: the scorecard does not show three wickets in a row for ${what}: ${matchId}`);
        continue;
      }
      doubts.push(
        credits.some(Boolean)
          ? `Hat-trick: ${what} — three wickets in a row on the scorecard: ${matchId}`
          : `Hat-trick: ${what} — the scorecard does not name bowlers, so it cannot be checked: ${matchId}`,
      );
      items.push({ participantId: b.participantId, inningsId: inn.id, name, club: side.club, match: side.match, count: b.hatTricks });
    }
  }
  return { items, doubts };
}

export function bowling(cards) {
  const hat = new Set(hatTricks(cards).items.map((h) => `${h.inningsId}:${h.participantId}`));
  const items = [];
  for (const { inn, bowling: side } of inningsOf(cards)) {
    for (const b of inn.bowling ?? []) {
      if (!b.wicketsTaken) continue;
      items.push({
        badge: hat.has(`${inn.id}:${b.participantId}`) ? "Hat-trick" : undefined,
        names: [side.name(b.participantId, b.playerShortName)],
        big: `${b.wicketsTaken}/${b.runsConceded}`,
        small: `${oversText(b.oversBowled)} overs`,
        club: side.club,
        match: side.match,
        logo: side.logo,
        wickets: b.wicketsTaken,
        runs: b.runsConceded,
        balls: balls(b.oversBowled),
      });
    }
  }
  return topFive(items, (x) => [x.wickets, -x.runs], (a, b) => a.balls - b.balls);
}

export function fielding(cards) {
  const items = [];
  for (const { inn, bowling: side } of inningsOf(cards)) {
    for (const f of inn.fielding ?? []) {
      const catches = f.totalCatches ?? f.catches ?? 0;
      const stumpings = f.stumpings ?? 0;
      const runOuts = f.runOuts ?? (f.assistedRunOuts ?? 0) + (f.unassistedRunOuts ?? 0);
      const total = catches + stumpings + runOuts;
      if (!total) continue;
      const keeper = (f.wicketKeeperCatches ?? 0) > 0 || stumpings > 0 || side.keepers.has(f.participantId);
      const parts =
        stumpings || runOuts
          ? [catches && `${catches} ct`, stumpings && `${stumpings} st`, runOuts && `${runOuts} ro`].filter(Boolean)
          : [`${catches === 1 ? "catch" : "catches"}`];
      items.push({
        names: [side.name(f.participantId, f.playerShortName)],
        big: String(total),
        small: [...parts, keeper && "wk"].filter(Boolean).join(" · "),
        // For a shared row: the word under the figure, and what is left to say beside each name.
        unit: stumpings || runOuts ? "dismissals" : parts[0],
        detail: [...(stumpings || runOuts ? parts : []), keeper && "wk"].filter(Boolean).join(" · "),
        club: side.club,
        match: side.match,
        logo: side.logo,
        total,
        catches,
      });
    }
  }
  return topFive(items, (x) => [x.total, x.catches]);
}

/**
 * Partnerships, rebuilt from the fall of wickets: the two batters in at each wicket, the runs
 * added since the last one, and the stand still unbroken at the close. PlayHQ does not split a
 * stand between its two batters, so each batter's own innings is shown beside their name.
 *
 * A wicket that names a batter who should not be in — a retirement, a private player's
 * placeholder id, a scorer's slip — leaves the pair uncertain; those innings are listed in
 * `doubts` for checking, and their stands are still counted.
 *
 * Two sanity checks drop stands outright (and say so in `doubts`): an innings whose fall of
 * wickets has fewer wickets than batters dismissed gives no stands at all (a scorer who never
 * entered it would otherwise make the whole total an unbroken opening stand), and a stand worth
 * more than its two batters' runs plus every extra in the innings cannot be right.
 */
export function partnerships(cards) {
  const items = [];
  const doubts = [];
  for (const { inn, matchId, batting: side } of inningsOf(cards)) {
    const order = (inn.batting ?? [])
      .filter((b) => (b.batInstance ?? 1) === 1 && !/did not bat/i.test(b.dismissalType ?? ""))
      .sort((a, b) => a.batOrder - b.batOrder);
    if (order.length < 2) continue;
    const where = `${side.club} (${side.match})`;
    const fows = inn.fallOfWickets ?? [];
    // "Retired out" is a wicket; not out, retired hurt and retired not out are not.
    const outs = order.filter((b) => !/not out|retired(?! out)/i.test(b.dismissalType ?? "")).length;
    if (fows.length < outs) {
      doubts.push(
        `${where} — fall of wickets incomplete in PlayHQ (${fows.length} of ${outs} wickets), its partnerships are left out: ${matchId}`,
      );
      continue;
    }
    const batted = (inn.batting ?? []).reduce((t, b) => t + (b.runsScored ?? 0), 0);
    const extras = Math.max(0, (inn.runsScored ?? 0) - batted);
    const label = (b) => `${side.name(b.participantId, b.playerShortName)}`;
    const score = (b) => `${b.runsScored}${/not out|retired/i.test(b.dismissalType ?? "") ? "*" : ""}`;
    const queue = [...order];
    const crease = [queue.shift(), queue.shift()];
    let prev = 0;
    let wicket = 0;
    let doubtful = false;
    const add = (runs, unbroken) => {
      if (runs <= 0 || crease.length < 2) return;
      const pair = [...crease].sort((a, b) => a.batOrder - b.batOrder);
      const most = pair[0].runsScored + pair[1].runsScored + extras;
      if (runs > most) {
        doubts.push(
          `${where} — ${runs}-run ${ordinal(wicket + 1)} wkt stand left out: ${pair.map((b) => `${label(b)} ${score(b)}`).join(" & ")} plus ${extras} extras make at most ${most}: ${matchId}`,
        );
        return;
      }
      items.push({
        names: pair.map((b) => [label(b), score(b)]),
        big: `${runs}${unbroken ? "*" : ""}`,
        small: `${ordinal(wicket + 1)} wkt`,
        club: side.club,
        match: side.match,
        logo: side.logo,
        runs,
      });
    };
    for (const fw of [...(inn.fallOfWickets ?? [])].sort((a, b) => a.order - b.order)) {
      add(fw.runs - prev, false);
      prev = fw.runs;
      wicket++;
      const at = crease.findIndex((b) => b.participantId === fw.participantId);
      if (at >= 0 && fw.playerShortName !== PRIVATE) crease.splice(at, 1);
      else if (at >= 0) {
        // A private player's placeholder id matches any private player; take the one in first.
        crease.splice(at, 1);
      } else {
        doubtful = true;
        crease.pop();
      }
      if (queue.length) crease.push(queue.shift());
    }
    if ((inn.runsScored ?? 0) > prev) add(inn.runsScored - prev, true);
    if (doubtful) doubts.push(`${where} — partnership pairs may be wrong: ${matchId}`);
  }
  return { ...topFive(items, (x) => [x.runs]), doubts };
}
