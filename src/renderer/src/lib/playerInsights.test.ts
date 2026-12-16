import { describe, expect, it } from 'vitest'
import type { MatchHistoryParticipantSummary, MatchHistorySummary } from '../../../shared/types'
import {
  buildPlayerInsights,
  describePlayerStyle,
  selectInsightSample,
  type InsightScope
} from './playerInsights'

const NOW = Date.UTC(2026, 7, 27)

function participant(
  puuid: string,
  teamId: number,
  role: string,
  championName: string,
  overrides: Partial<MatchHistoryParticipantSummary> = {}
): MatchHistoryParticipantSummary {
  return {
    puuid,
    teamId,
    championName,
    displayName: puuid,
    teamPosition: role,
    kills: 5,
    deaths: 4,
    assists: 6,
    cs: 210,
    goldEarned: 12_500,
    win: teamId === 100,
    damageToChampions: 22_000,
    damageTaken: 25_000,
    damageToObjectives: 12_000,
    damageToTurrets: 5_000,
    visionScore: 24,
    wardsPlaced: 10,
    wardsKilled: 3,
    controlWardsPlaced: 1,
    turretKills: 2,
    totalTimeSpentDead: 120,
    killParticipation: 0.55,
    teamDamageShare: 0.24,
    soloKills: 2,
    items: [],
    summoner1Id: 4,
    summoner2Id: 12,
    keystoneId: 8437,
    ...overrides
  }
}

function match(
  index: number,
  daysAgo: number,
  role = 'TOP',
  champion = 'Yorick'
): MatchHistorySummary {
  const owner = participant('owner', 100, role, champion, {
    cs: 230 + index,
    goldEarned: 13_500 + index * 10
  })
  const opponent = participant(`opponent-${index}`, 200, role, 'Sion', {
    win: false,
    cs: 190,
    goldEarned: 11_800,
    damageToChampions: 18_000
  })
  return {
    matchId: `SG2_${index}`,
    gameStartTimestamp: NOW - daysAgo * 86_400_000,
    gameEndTimestamp: NOW - daysAgo * 86_400_000 + 1_800_000,
    gameDuration: 1_800,
    gameMode: 'CLASSIC',
    gameVersion: '16.16',
    championName: champion,
    kills: owner.kills,
    deaths: owner.deaths,
    assists: owner.assists,
    win: true,
    teamPosition: role,
    enemyChampionName: opponent.championName,
    puuid: 'owner',
    platform: 'sg2',
    accountLabel: 'Player#SG',
    queueId: 420,
    cs: owner.cs,
    goldEarned: owner.goldEarned,
    goldDiff: owner.goldEarned - opponent.goldEarned,
    damageToChampions: owner.damageToChampions ?? null,
    visionScore: owner.visionScore ?? null,
    summoner1Id: owner.summoner1Id,
    summoner2Id: owner.summoner2Id,
    keystoneId: owner.keystoneId,
    items: [],
    participants: [owner, opponent]
  }
}

const BASE_SCOPE: InsightScope = {
  accountPuuid: '',
  champion: '',
  role: 'TOP',
  queueId: '420',
  sampleMode: 'matches',
  sampleValue: 2
}

describe('player insight sampling', () => {
  it('filters the scope before taking the requested number of matches', () => {
    const matches = [match(1, 1), match(2, 2, 'MIDDLE', 'Ahri'), match(3, 3), match(4, 4)]
    const sample = selectInsightSample(matches, BASE_SCOPE, NOW)

    expect(sample.selected.map((item) => item.matchId)).toEqual(['SG2_1', 'SG2_3'])
    expect(sample.previous.map((item) => item.matchId)).toEqual(['SG2_4'])
    expect(sample.qualifyingCount).toBe(3)
  })

  it('supports a custom rolling day window and its preceding comparison window', () => {
    const matches = [match(1, 2), match(2, 12), match(3, 17), match(4, 35)]
    const sample = selectInsightSample(
      matches,
      { ...BASE_SCOPE, sampleMode: 'days', sampleValue: 15 },
      NOW
    )

    expect(sample.selected.map((item) => item.matchId)).toEqual(['SG2_1', 'SG2_2'])
    expect(sample.previous.map((item) => item.matchId)).toEqual(['SG2_3'])
  })

  it('can isolate either linked account or combine both', () => {
    const first = match(1, 1)
    const second = match(2, 2)
    second.puuid = 'second-owner'
    second.accountLabel = 'Second#SG'
    second.participants[0].puuid = 'second-owner'

    const combined = selectInsightSample(
      [first, second],
      { ...BASE_SCOPE, accountPuuid: '', sampleValue: 10 },
      NOW
    )
    const firstOnly = selectInsightSample(
      [first, second],
      { ...BASE_SCOPE, accountPuuid: 'owner', sampleValue: 10 },
      NOW
    )
    const secondOnly = selectInsightSample(
      [first, second],
      { ...BASE_SCOPE, accountPuuid: 'second-owner', sampleValue: 10 },
      NOW
    )

    expect(combined.selected).toHaveLength(2)
    expect(firstOnly.selected.map((item) => item.accountLabel)).toEqual(['Player#SG'])
    expect(secondOnly.selected.map((item) => item.accountLabel)).toEqual(['Second#SG'])
  })
})

describe('player insight aggregation', () => {
  it('uses non-user same-role participants as the local peer benchmark', () => {
    const result = buildPlayerInsights(
      [match(1, 1), match(2, 2), match(3, 3)],
      { ...BASE_SCOPE, sampleValue: 3 },
      'peers',
      ['owner'],
      NOW
    )

    expect(result.sample.selected).toHaveLength(3)
    expect(result.peerCount).toBe(3)
    expect(result.axes.find((axis) => axis.key === 'farming')?.score).toBeGreaterThan(50)
    expect(result.metrics.find((metric) => metric.key === 'csPerMin')?.comparison).toBeCloseTo(
      190 / 30
    )
    expect(result.metrics.find((metric) => metric.key === 'winRate')?.comparison).toBeNull()
    expect(result.metrics.find((metric) => metric.key === 'laneCs')?.value).toBeGreaterThan(1)
    expect(result.metrics.find((metric) => metric.key === 'objectiveDamage')?.value).toBe(400)
    expect(result.metrics.find((metric) => metric.key === 'controlWards')?.value).toBe(1)
  })

  it('excludes every linked account from peer rows', () => {
    const first = match(1, 1)
    first.participants.push(participant('second-linked-account', 200, 'TOP', 'Poppy'))

    const result = buildPlayerInsights(
      [first],
      { ...BASE_SCOPE, sampleValue: 1 },
      'peers',
      ['owner', 'second-linked-account'],
      NOW
    )

    expect(result.peerCount).toBe(1)
  })

  it('uses the chosen comparison for both percentiles and averages', () => {
    const matches = [match(1, 1), match(2, 2), match(3, 3), match(4, 4)]
    const report = (mode: 'previous' | 'peers' | 'none') =>
      buildPlayerInsights(matches, BASE_SCOPE, mode, ['owner'], NOW)
    const farming = (mode: 'previous' | 'peers' | 'none') =>
      report(mode).axes.find((a) => a.key === 'farming')
    expect(report('none').insights).toEqual([])
    expect(report('previous').insights).toContain('You won 100% of the previous 2 games.')
    expect(farming('peers')?.comparisonScore).toBe(50)
    expect(farming('peers')?.score).toBe(100)
    expect(farming('previous')?.score).toBe(0)
    expect(report('previous').metrics.find((m) => m.key === 'csPerMin')?.comparison).toBeCloseTo(
      233.5 / 30
    )
    expect(report('previous').metrics.find((m) => m.key === 'laneGold')?.comparison).toBeCloseTo(
      1735 / 30
    )
    expect(report('none').axes.every((a) => a.score === null && a.comparisonCount === 0)).toBe(true)
    expect(report('none').metrics.every((m) => m.comparison === null)).toBe(true)
  })

  it('does not double the lead by subtracting the inverse opponent difference', () => {
    const r = buildPlayerInsights([match(1, 1)], BASE_SCOPE, 'peers', ['owner'], NOW)
    expect(r.metrics.find((m) => m.key === 'laneGold')).toMatchObject({
      value: 57,
      comparison: null
    })
    expect(r.metrics.find((m) => m.key === 'laneCs')?.comparison).toBeNull()
  })

  it('distinguishes tied values from missing data and skips unscored axes', () => {
    const matches = Array.from({ length: 12 }, (_, i) => match(i, i))
    for (const game of matches) {
      const [owner, opponent] = game.participants
      owner.goldEarned = opponent.goldEarned
      owner.visionScore = opponent.visionScore = 13
      owner.damageToObjectives = undefined
      opponent.damageToChampions = undefined
    }
    const r = buildPlayerInsights(
      matches,
      { ...BASE_SCOPE, sampleValue: 12 },
      'peers',
      ['owner'],
      NOW
    )
    expect(r.axes.find((a) => a.key === 'objectives')).toMatchObject({
      score: null,
      sampleCount: 0,
      comparisonCount: 12
    })
    expect(r.axes.find((a) => a.key === 'fighting')).toMatchObject({
      score: null,
      comparisonCount: 0
    })
    expect(r.axes.find((a) => a.key === 'vision')?.score).toBe(50)
    expect(r.axes.find((a) => a.key === 'laning')?.score).toBe(50)
    expect(describePlayerStyle(r.axes, r.metrics).traits.map((t) => t.label)).not.toContain(
      'Gold lead'
    )
  })

  it('ignores short games, invalid durations and missing players, and compares only opponents', () => {
    const valid = match(4, 4)
    valid.participants.push(participant('teammate', 100, 'TOP', 'Gnar'))
    const matches = [
      { ...match(1, 1), gameDuration: 299 },
      { ...match(2, 2), gameDuration: NaN },
      { ...match(3, 3), participants: [] },
      valid
    ]
    const r = buildPlayerInsights(matches, BASE_SCOPE, 'peers', ['owner'], NOW)
    expect(r.sample.selected).toEqual([valid])
    expect(r.peerCount).toBe(1)
    const withoutRoles = buildPlayerInsights(
      [match(1, 1, '')],
      { ...BASE_SCOPE, role: '' },
      'peers',
      ['owner'],
      NOW
    )
    expect(withoutRoles.peerCount).toBe(0)
    expect(withoutRoles.metrics.find((m) => m.key === 'laneGold')?.value).toBeNull()
  })

  it('uses total takedowns and deaths for KDA, including deathless games', () => {
    const first = match(1, 1)
    first.participants[0].deaths = 0
    const r = buildPlayerInsights([first, match(2, 2)], BASE_SCOPE, 'peers', ['owner'], NOW)
    expect(r.metrics.find((m) => m.key === 'kda')?.value).toBe(22 / 4)
    expect(r.axes.find((a) => a.key === 'survival')?.score).toBe(100)
  })

  it('describes an objective-heavy independent profile from its evidence', () => {
    const matches = [match(1, 1), match(2, 2), match(3, 3)]
    for (const item of matches) {
      const owner = item.participants[0]
      const opponent = item.participants[1]
      owner.damageToObjectives = 30_000
      owner.damageToTurrets = 12_000
      owner.killParticipation = 0.34
      opponent.damageToObjectives = 2_000
      opponent.damageToTurrets = 1_000
    }
    const result = buildPlayerInsights(
      matches,
      { ...BASE_SCOPE, sampleValue: 3 },
      'peers',
      ['owner'],
      NOW
    )
    const style = describePlayerStyle(result.axes, result.metrics)

    expect(style.title).toBe('Side-lane pressure specialist')
    expect(style.summary).toContain('structures and objective pressure')
    expect(style.traits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Independent style', evidence: '34% kill participation' })
      ])
    )
  })
})
