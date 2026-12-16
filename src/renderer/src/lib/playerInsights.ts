import type { MatchHistoryParticipantSummary, MatchHistorySummary } from '../../../shared/types'

export type InsightSampleMode = 'matches' | 'days'
export type InsightBenchmark = 'peers' | 'previous' | 'none'

export interface InsightScope {
  accountPuuid: string
  champion: string
  role: string
  queueId: string
  sampleMode: InsightSampleMode
  sampleValue: number
}

export interface InsightSample {
  selected: MatchHistorySummary[]
  previous: MatchHistorySummary[]
  qualifyingCount: number
}

export interface InsightMetricSummary {
  key: string
  label: string
  value: number | null
  comparison: number | null
  format: 'percent' | 'decimal' | 'number' | 'signed'
  higherIsBetter: boolean
}

export interface InsightAxis {
  key: string
  label: string
  score: number | null
  comparisonScore: number | null
  sampleCount: number
  comparisonCount: number
  valueLabel: string
  comparisonLabel: string | null
}

export interface PlayerStyleTrait {
  label: string
  evidence: string
  tone: 'positive' | 'neutral' | 'warning'
}

export interface PlayerStyleSummary {
  title: string
  summary: string
  traits: PlayerStyleTrait[]
}

export interface PlayerInsightResult {
  sample: InsightSample
  metrics: InsightMetricSummary[]
  axes: InsightAxis[]
  insights: string[]
  peerCount: number
  previousCount: number
}

interface PerformanceRow {
  match: MatchHistorySummary
  participant: MatchHistoryParticipantSummary
  durationMinutes: number
  csPerMin: number
  goldPerMin: number
  damagePerMin: number | null
  damageTakenPerMin: number | null
  objectiveDamagePerMin: number | null
  turretDamagePerMin: number | null
  visionPerMin: number | null
  deathsPerGame: number
  timeDeadPerMin: number | null
  killParticipation: number | null
  teamDamageShare: number | null
  soloKillsPerGame: number | null
  turretKillsPerGame: number | null
  controlWardsPerGame: number | null
  laneGoldDiffPerMin: number | null
  laneCsDiffPerMin: number | null
}

const VALID_ROLES = new Set(['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'])
const MIN_GAME_SECONDS = 5 * 60
const DAY_MS = 24 * 60 * 60 * 1000

function normalizedRole(role: string | null | undefined): string {
  const value = (role ?? '').toUpperCase()
  return VALID_ROLES.has(value) ? value : ''
}

function ownerFor(match: MatchHistorySummary): MatchHistoryParticipantSummary | null {
  return match.participants.find((participant) => participant.puuid === match.puuid) ?? null
}

function matchesScope(match: MatchHistorySummary, scope: InsightScope): boolean {
  const owner = ownerFor(match)
  if (!owner || !Number.isFinite(match.gameDuration) || match.gameDuration < MIN_GAME_SECONDS)
    return false
  if (scope.accountPuuid && match.puuid !== scope.accountPuuid) return false
  if (scope.champion && owner.championName !== scope.champion) return false
  if (scope.role && normalizedRole(owner.teamPosition) !== scope.role) return false
  if (scope.queueId && String(match.queueId ?? '') !== scope.queueId) return false
  return true
}

export function selectInsightSample(
  matches: MatchHistorySummary[],
  scope: InsightScope,
  now = Date.now()
): InsightSample {
  const qualifying = matches
    .filter((match) => matchesScope(match, scope))
    .sort((a, b) => b.gameStartTimestamp - a.gameStartTimestamp)
  const size = Math.min(1000, Math.max(1, Math.floor(scope.sampleValue) || 1))

  if (scope.sampleMode === 'days') {
    const selectedStart = now - size * DAY_MS
    const previousStart = selectedStart - size * DAY_MS
    return {
      selected: qualifying.filter((match) => match.gameStartTimestamp >= selectedStart),
      previous: qualifying.filter(
        (match) =>
          match.gameStartTimestamp >= previousStart && match.gameStartTimestamp < selectedStart
      ),
      qualifyingCount: qualifying.length
    }
  }

  return {
    selected: qualifying.slice(0, size),
    previous: qualifying.slice(size, size * 2),
    qualifyingCount: qualifying.length
  }
}

function sameRoleOpponent(
  match: MatchHistorySummary,
  participant: MatchHistoryParticipantSummary
): MatchHistoryParticipantSummary | null {
  const role = normalizedRole(participant.teamPosition)
  if (!role) return null
  return (
    match.participants.find(
      (candidate) =>
        candidate.teamId !== participant.teamId && normalizedRole(candidate.teamPosition) === role
    ) ?? null
  )
}

function toPerformanceRow(
  match: MatchHistorySummary,
  participant: MatchHistoryParticipantSummary
): PerformanceRow | null {
  const durationMinutes = match.gameDuration / 60
  if (durationMinutes <= 0) return null
  const opponent = sameRoleOpponent(match, participant)
  const numberOrNull = (value: number | null | undefined): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null
  const perMinute = (value: number | null | undefined): number | null => {
    const number = numberOrNull(value)
    return number === null ? null : number / durationMinutes
  }

  return {
    match,
    participant,
    durationMinutes,
    csPerMin: participant.cs / durationMinutes,
    goldPerMin: participant.goldEarned / durationMinutes,
    damagePerMin: perMinute(participant.damageToChampions),
    damageTakenPerMin: perMinute(participant.damageTaken),
    objectiveDamagePerMin: perMinute(participant.damageToObjectives),
    turretDamagePerMin: perMinute(participant.damageToTurrets),
    visionPerMin: perMinute(participant.visionScore),
    deathsPerGame: participant.deaths,
    timeDeadPerMin: perMinute(participant.totalTimeSpentDead),
    killParticipation: numberOrNull(participant.killParticipation),
    teamDamageShare: numberOrNull(participant.teamDamageShare),
    soloKillsPerGame: numberOrNull(participant.soloKills),
    turretKillsPerGame: numberOrNull(participant.turretKills),
    controlWardsPerGame: numberOrNull(participant.controlWardsPlaced),
    laneGoldDiffPerMin: opponent
      ? (participant.goldEarned - opponent.goldEarned) / durationMinutes
      : null,
    laneCsDiffPerMin: opponent ? (participant.cs - opponent.cs) / durationMinutes : null
  }
}

function personalRows(matches: MatchHistorySummary[]): PerformanceRow[] {
  return matches.flatMap((match) => {
    const owner = ownerFor(match)
    if (!owner) return []
    const row = toPerformanceRow(match, owner)
    return row ? [row] : []
  })
}

function peerRows(matches: MatchHistorySummary[], userPuuids: Set<string>): PerformanceRow[] {
  const rows: PerformanceRow[] = []
  const seen = new Set<string>()
  for (const match of matches) {
    const owner = ownerFor(match)
    if (!owner) continue
    const role = normalizedRole(owner.teamPosition)
    if (!role) continue
    for (const participant of match.participants) {
      if (participant.teamId === owner.teamId || userPuuids.has(participant.puuid)) continue
      if (normalizedRole(participant.teamPosition) !== role) continue
      const key = `${match.matchId}:${participant.puuid}`
      if (seen.has(key)) continue
      seen.add(key)
      const row = toPerformanceRow(match, participant)
      if (row) rows.push(row)
    }
  }
  return rows
}

function mean(values: Array<number | null | undefined>): number | null {
  const usable = values.filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value)
  )
  if (usable.length === 0) return null
  return usable.reduce((sum, value) => sum + value, 0) / usable.length
}

function median(values: Array<number | null | undefined>): number | null {
  const usable = values
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => a - b)
  if (usable.length === 0) return null
  const middle = Math.floor(usable.length / 2)
  return usable.length % 2 === 0 ? (usable[middle - 1] + usable[middle]) / 2 : usable[middle]
}

function ratioKda(rows: PerformanceRow[]): number | null {
  if (rows.length === 0) return null
  const killsAndAssists = rows.reduce(
    (sum, row) => sum + row.participant.kills + row.participant.assists,
    0
  )
  const deaths = rows.reduce((sum, row) => sum + row.participant.deaths, 0)
  return deaths > 0 ? killsAndAssists / deaths : killsAndAssists
}

function winRate(rows: PerformanceRow[]): number | null {
  if (rows.length === 0) return null
  return rows.filter((row) => row.match.win).length / rows.length
}

function percentile(value: number | null, population: Array<number | null>): number | null {
  if (value === null) return null
  const usable = population.filter((candidate): candidate is number => candidate !== null)
  if (usable.length === 0) return null
  // Averaging repeated fractions can introduce a tiny rounding error.
  const tolerance = 1e-9
  const below = usable.filter((candidate) => candidate < value - tolerance).length
  const equal = usable.filter((candidate) => Math.abs(candidate - value) <= tolerance).length
  return Math.round(((below + equal * 0.5) / usable.length) * 100)
}

function formatAxisValue(value: number | null, suffix = ''): string {
  return value === null ? 'Not available' : `${value.toFixed(1)}${suffix}`
}

interface AxisDefinition {
  key: string
  label: string
  value: (row: PerformanceRow) => number | null
  display: (value: number | null) => string
}

const AXES: AxisDefinition[] = [
  {
    key: 'laning',
    label: 'Gold diff',
    value: (row) => row.laneGoldDiffPerMin,
    display: (value) => formatAxisValue(value, ' gold diff/min')
  },
  {
    key: 'farming',
    label: 'Farming',
    value: (row) => row.csPerMin,
    display: (value) => formatAxisValue(value, ' CS/min')
  },
  {
    key: 'fighting',
    label: 'Damage',
    value: (row) => row.damagePerMin,
    display: (value) => formatAxisValue(value, ' damage/min')
  },
  {
    key: 'survival',
    label: 'Survival',
    value: (row) => -row.deathsPerGame,
    display: (value) => formatAxisValue(value === null ? null : -value, ' deaths/game')
  },
  {
    key: 'objectives',
    label: 'Objectives',
    value: (row) => row.objectiveDamagePerMin,
    display: (value) => formatAxisValue(value, ' damage/min')
  },
  {
    key: 'vision',
    label: 'Vision',
    value: (row) => row.visionPerMin,
    display: (value) => formatAxisValue(value, ' vision/min')
  }
]

function metricSummaries(
  current: PerformanceRow[],
  comparison: PerformanceRow[]
): InsightMetricSummary[] {
  const metric = (
    key: string,
    label: string,
    values: (rows: PerformanceRow[]) => number | null,
    format: InsightMetricSummary['format'],
    higherIsBetter = true
  ): InsightMetricSummary => ({
    key,
    label,
    value: values(current),
    comparison: values(comparison),
    format,
    higherIsBetter
  })

  return [
    metric('winRate', 'Win rate', winRate, 'percent'),
    metric('kda', 'KDA', ratioKda, 'decimal'),
    metric('csPerMin', 'CS / min', (rows) => mean(rows.map((row) => row.csPerMin)), 'decimal'),
    metric('goldPerMin', 'Gold / min', (rows) => mean(rows.map((row) => row.goldPerMin)), 'number'),
    metric(
      'laneGold',
      'Gold diff / min',
      (rows) => mean(rows.map((row) => row.laneGoldDiffPerMin)),
      'signed'
    ),
    metric(
      'laneCs',
      'CS diff / min',
      (rows) => mean(rows.map((row) => row.laneCsDiffPerMin)),
      'signed'
    ),
    metric(
      'damagePerMin',
      'Damage / min',
      (rows) => mean(rows.map((row) => row.damagePerMin)),
      'number'
    ),
    metric(
      'killParticipation',
      'Kill participation',
      (rows) => mean(rows.map((row) => row.killParticipation)),
      'percent'
    ),
    metric(
      'teamDamageShare',
      'Team damage share',
      (rows) => mean(rows.map((row) => row.teamDamageShare)),
      'percent'
    ),
    metric(
      'soloKills',
      'Solo kills / game',
      (rows) => mean(rows.map((row) => row.soloKillsPerGame)),
      'decimal'
    ),
    metric(
      'visionPerMin',
      'Vision / min',
      (rows) => mean(rows.map((row) => row.visionPerMin)),
      'decimal'
    ),
    metric(
      'deaths',
      'Deaths / game',
      (rows) => mean(rows.map((row) => row.deathsPerGame)),
      'decimal',
      false
    ),
    metric(
      'turretDamage',
      'Turret damage / min',
      (rows) => mean(rows.map((row) => row.turretDamagePerMin)),
      'number'
    ),
    metric(
      'objectiveDamage',
      'Objective damage / min',
      (rows) => mean(rows.map((row) => row.objectiveDamagePerMin)),
      'number'
    ),
    metric(
      'turretKills',
      'Turrets / game',
      (rows) => mean(rows.map((row) => row.turretKillsPerGame)),
      'decimal'
    ),
    metric(
      'controlWards',
      'Control wards / game',
      (rows) => mean(rows.map((row) => row.controlWardsPerGame)),
      'decimal'
    )
  ]
}

export function describePlayerStyle(
  axes: InsightAxis[],
  metrics: InsightMetricSummary[]
): PlayerStyleSummary {
  const metric = (key: string): InsightMetricSummary | undefined =>
    metrics.find((item) => item.key === key)
  const ranked = axes
    .filter((item): item is InsightAxis & { score: number } => item.score !== null)
    .sort((a, b) => b.score - a.score)
  // Low participation adds evidence for the pressure profile when axes tie.
  const killParticipation = metric('killParticipation')?.value
  const pressure = ranked.find((axis) => axis.key === 'objectives')
  const strongest =
    pressure && pressure.score === ranked[0].score && (killParticipation ?? 1) < 0.45
      ? pressure
      : ranked[0]
  const weakest = ranked[ranked.length - 1]
  const laneGold = metric('laneGold')?.value
  const percentileLabel = (score: number): string => {
    const mod100 = score % 100
    if (mod100 >= 11 && mod100 <= 13) return `${score}th percentile`
    if (score % 10 === 1) return `${score}st percentile`
    if (score % 10 === 2) return `${score}nd percentile`
    if (score % 10 === 3) return `${score}rd percentile`
    return `${score}th percentile`
  }

  let title = 'Balanced profile'
  let summary = strongest
    ? `Best result · ${strongest.label.toLowerCase()} at the ${percentileLabel(strongest.score)}.`
    : 'No comparison available.'
  if (strongest && strongest.score >= 70) {
    const titles: Record<string, string> = {
      objectives:
        (killParticipation ?? 1) < 0.45 ? 'Side-lane pressure specialist' : 'Objective specialist',
      fighting: 'Damage dealer',
      laning: (laneGold ?? 0) > 0 ? 'Gold advantage' : 'Economy focus',
      farming: 'Efficient farmer',
      vision: 'Vision specialist',
      survival: 'Low-risk player'
    }
    title = titles[strongest.key]
    const evidence =
      strongest.key === 'objectives'
        ? 'structures and objective pressure'
        : strongest.label.toLowerCase()
    summary = `${percentileLabel(strongest.score)} for ${evidence}.`
  } else if (weakest && weakest.score <= 35) {
    title = 'Room to improve'
    summary = `Lowest result · ${weakest.label.toLowerCase()} at the ${percentileLabel(weakest.score)}.`
  }

  const traits: PlayerStyleTrait[] = []
  if (strongest) {
    traits.push({
      label: strongest.label,
      evidence: percentileLabel(strongest.score),
      tone: strongest.score >= 65 ? 'positive' : 'neutral'
    })
  }
  if (typeof laneGold === 'number' && Math.abs(laneGold) >= 0.05) {
    traits.push({
      label: laneGold >= 0 ? 'Gold lead' : 'Gold deficit',
      evidence: `${laneGold >= 0 ? '+' : ''}${laneGold.toFixed(1)} gold/min`,
      tone: laneGold >= 0 ? 'positive' : 'warning'
    })
  }
  if (typeof killParticipation === 'number') {
    traits.push({
      label:
        killParticipation < 0.42
          ? 'Independent style'
          : killParticipation > 0.58
            ? 'Team-oriented'
            : 'Flexible grouping',
      evidence: `${Math.round(killParticipation * 100)}% kill participation`,
      tone: 'neutral'
    })
  }
  if (weakest && weakest.score <= 40) {
    traits.push({
      label: `${weakest.label} needs attention`,
      evidence: percentileLabel(weakest.score),
      tone: 'warning'
    })
  }

  return { title, summary, traits: traits.slice(0, 4) }
}

export function isRatedAxis(axis: InsightAxis): boolean {
  return axis.score !== null && axis.sampleCount >= 10 && axis.comparisonCount >= 10
}

export function buildPlayerInsights(
  matches: MatchHistorySummary[],
  scope: InsightScope,
  benchmark: InsightBenchmark,
  linkedPuuids: string[],
  now = Date.now()
): PlayerInsightResult {
  const sample = selectInsightSample(matches, scope, now)
  const current = personalRows(sample.selected)
  const previous = personalRows(sample.previous)
  const peers = benchmark === 'peers' ? peerRows(sample.selected, new Set(linkedPuuids)) : []
  const comparison = benchmark === 'previous' ? previous : peers

  // Rank the player's average against individual performances in the chosen
  // group. The reference line is the median, not a global rank.
  const axes = AXES.map((axis) => {
    const sampleValues = current
      .map(axis.value)
      .filter((v): v is number => v !== null && Number.isFinite(v))
    const currentValue = mean(sampleValues)
    const population = comparison
      .map(axis.value)
      .filter((v): v is number => v !== null && Number.isFinite(v))
    const reference = median(population)
    return {
      key: axis.key,
      label: axis.label,
      score: percentile(currentValue, population),
      comparisonScore: reference === null ? null : 50,
      sampleCount: sampleValues.length,
      comparisonCount: population.length,
      valueLabel: axis.display(currentValue),
      comparisonLabel: reference === null ? null : axis.display(reference)
    }
  })

  const metrics = metricSummaries(current, comparison)
  // The opposing win rate mirrors our losses. Gold and CS differences
  // already subtract the opponent, so subtracting their delta doubles it.
  if (benchmark === 'peers') {
    for (const metric of metrics) {
      if (['winRate', 'laneGold', 'laneCs'].includes(metric.key)) metric.comparison = null
    }
  }
  // Keep the text summary available to headless report consumers too.
  const rated = axes.filter(isRatedAxis)
  const insights: string[] = []
  if (current.length && benchmark !== 'none') {
    if (rated.length) insights.push(describePlayerStyle(rated, metrics).summary)
    else if (!comparison.length)
      insights.push('Try a different range or comparison to see percentiles.')
    else insights.push('Percentiles need 10 games on each side of the comparison.')
    const previousRate = winRate(previous)
    if (benchmark === 'previous' && previousRate !== null) {
      insights.push(
        `You won ${Math.round(previousRate * 100)}% of the previous ${previous.length} ${previous.length === 1 ? 'game' : 'games'}.`
      )
    }
  }
  return {
    sample,
    insights,
    metrics,
    axes,
    peerCount: peers.length,
    previousCount: previous.length
  }
}
