import { useMemo, useState, useRef, useLayoutEffect } from 'react'
import {
  Activity,
  CalendarDays,
  ChevronRight,
  Coins,
  History,
  LayoutDashboard,
  MapPinned,
  RotateCcw,
  Swords,
  TrendingUp,
  RefreshCw,
  Check,
  X,
  Video as VideoIcon
} from 'lucide-react'
import type {
  AppSettings,
  VideoRow,
  MatchHistoryParticipantSummary,
  MatchHistorySummary
} from '../../../shared/types'
import {
  buildPlayerInsights,
  isRatedAxis,
  describePlayerStyle,
  type InsightBenchmark,
  type InsightMetricSummary,
  type InsightSampleMode,
  type InsightScope
} from '../lib/playerInsights'
import { ROLE_OPTIONS, QUEUE_OPTIONS } from './FilterPanel'
import { championDisplayName, championIconUrl, useDDragon } from '../lib/useDDragon'

interface PlayerInsightsProps {
  controls: ReturnType<typeof useInsightControls>
  refreshing: boolean
  error: string | null
  onRefresh: () => void
  recordings: ReadonlyMap<string, VideoRow>
  settings: AppSettings
  matches: MatchHistorySummary[]
  loading: boolean
  recordingCount: number
  onShowMatches: () => void
  onShowRecordings: () => void
  onOpenMatch: (match: MatchHistorySummary) => void
}

type InsightTab = 'overview' | 'combat' | 'lane' | 'map' | 'patterns'

const INSIGHT_TABS: Array<{
  key: InsightTab
  label: string
  icon: JSX.Element
}> = [
  { key: 'overview', label: 'Overview', icon: <LayoutDashboard size={15} /> },
  { key: 'combat', label: 'Combat', icon: <Swords size={15} /> },
  { key: 'lane', label: 'Lane & Economy', icon: <Coins size={15} /> },
  { key: 'map', label: 'Map Impact', icon: <MapPinned size={15} /> },
  { key: 'patterns', label: 'Patterns', icon: <TrendingUp size={15} /> }
]

const MATCH_PRESETS = [30, 50, 100, 200]
const DAY_PRESETS = [7, 15, 30, 60, 100]

interface BreakdownRow {
  key: string
  games: number
  winRate: number
  kda: number
  csPerMin: number
}

interface PatternRow {
  label: string
  games: number
  winRate: number | null
}

interface TrendDefinition {
  label: string
  values: Array<{ average: number; dates: string; games: number }>
  format: (value: number) => string
}

function breakdownRows(
  matches: MatchHistorySummary[],
  keyFor: (match: MatchHistorySummary) => string
): BreakdownRow[] {
  const groups = new Map<string, MatchHistorySummary[]>()
  for (const match of matches) {
    const key = keyFor(match)
    if (!key) continue
    const group = groups.get(key)
    if (group) group.push(match)
    else groups.set(key, [match])
  }
  return [...groups.entries()]
    .map(([key, rows]) => {
      const killsAndAssists = rows.reduce((sum, row) => sum + row.kills + row.assists, 0)
      const deaths = rows.reduce((sum, row) => sum + row.deaths, 0)
      const wins = rows.filter((row) => row.win).length
      return {
        key,
        games: rows.length,
        winRate: wins / rows.length,
        kda: deaths > 0 ? killsAndAssists / deaths : killsAndAssists,
        csPerMin: rows.reduce((sum, row) => sum + row.cs / (row.gameDuration / 60), 0) / rows.length
      }
    })
    .sort((a, b) => b.games - a.games || b.winRate - a.winRate)
}

function conditionalWinRate(
  matches: MatchHistorySummary[],
  predicate: (match: MatchHistorySummary) => boolean
): { games: number; winRate: number | null } {
  const rows = matches.filter(predicate)
  return {
    games: rows.length,
    winRate: rows.length > 0 ? rows.filter((row) => row.win).length / rows.length : null
  }
}

function previousResultRates(matches: MatchHistorySummary[]): {
  afterWin: { games: number; winRate: number | null }
  afterLoss: { games: number; winRate: number | null }
} {
  const ordered = [...matches].sort((a, b) => a.gameStartTimestamp - b.gameStartTimestamp)
  const previousByAccount = new Map<string, boolean>()
  const afterWin: MatchHistorySummary[] = []
  const afterLoss: MatchHistorySummary[] = []
  for (const match of ordered) {
    const previous = previousByAccount.get(match.puuid)
    if (previous === true) afterWin.push(match)
    if (previous === false) afterLoss.push(match)
    previousByAccount.set(match.puuid, match.win)
  }
  const summarize = (rows: MatchHistorySummary[]) => ({
    games: rows.length,
    winRate: rows.length > 0 ? rows.filter((row) => row.win).length / rows.length : null
  })
  return { afterWin: summarize(afterWin), afterLoss: summarize(afterLoss) }
}

function ownerFor(match: MatchHistorySummary): MatchHistoryParticipantSummary | null {
  return match.participants.find((participant) => participant.puuid === match.puuid) ?? null
}

// The sample is newest first. Spread remainders across the chart so
// the last point never represents an unusually small group.
function chronologicalGroups(matches: MatchHistorySummary[], limit: number) {
  const count = Math.min(matches.length, limit)
  const boundary = (i: number) => Math.round((i * matches.length) / count)
  const ordered = [...matches].reverse()
  return Array.from({ length: count }, (_, i) => ordered.slice(boundary(i), boundary(i + 1)))
}

function buildTrend(
  matches: MatchHistorySummary[],
  valueFor: (match: MatchHistorySummary) => number | null
): TrendDefinition['values'] {
  return chronologicalGroups(matches, 12).flatMap((group) => {
    const usable = group.map(valueFor).filter((v): v is number => v !== null && Number.isFinite(v))
    return usable.length
      ? [
          {
            average: usable.reduce((sum, v) => sum + v, 0) / usable.length,
            dates: sampleDateRange(group),
            games: usable.length
          }
        ]
      : []
  })
}

function formatMetric(metric: InsightMetricSummary, value = metric.value): string {
  if (value === null) return '—'
  if (metric.format === 'percent') return `${Math.round(value * 100)}%`
  if (metric.format === 'decimal') return value.toFixed(1)
  if (metric.format === 'signed' && Math.abs(value) < 0.05) return '0.0'
  if (metric.format === 'signed') return `${value >= 0 ? '+' : ''}${value.toFixed(1)}`
  return Math.round(value).toLocaleString()
}

function metricDelta(metric: InsightMetricSummary): { text: string; good: boolean } | null {
  if (metric.value === null || metric.comparison === null) return null
  // Calculate with the same precision shown on the two labels.
  const displayValue = (v: number) =>
    metric.format === 'percent'
      ? Math.round(v * 100) / 100
      : metric.format === 'number'
        ? Math.round(v)
        : Number(v.toFixed(1))
  const delta = displayValue(metric.value) - displayValue(metric.comparison)
  const threshold = metric.format === 'percent' ? 0.005 : metric.format === 'number' ? 0.5 : 0.05
  if (Math.abs(delta) < threshold) return { text: 'Even', good: true }
  const formatted =
    metric.format === 'percent'
      ? `${Math.round(Math.abs(delta) * 100)}pt`
      : metric.format === 'decimal' || metric.format === 'signed'
        ? Math.abs(delta).toFixed(1)
        : Math.round(Math.abs(delta)).toLocaleString()
  const good = metric.higherIsBetter ? delta > 0 : delta < 0
  return { text: `${delta > 0 ? '▲' : '▼'} ${formatted}`, good }
}

function sampleDateRange(matches: MatchHistorySummary[]): string {
  if (matches.length === 0) return 'No qualifying matches'
  const timestamps = matches.map((match) => match.gameStartTimestamp)
  const earliest = new Date(Math.min(...timestamps))
  const latest = new Date(Math.max(...timestamps))
  const format = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: earliest.getFullYear() === latest.getFullYear() ? undefined : 'numeric'
  })
  if (format.format(earliest) === format.format(latest)) return format.format(earliest)
  return `${format.format(earliest)}–${format.format(latest)}`
}

function ordinal(value: number): string {
  const mod100 = value % 100
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`
  if (value % 10 === 1) return `${value}st`
  if (value % 10 === 2) return `${value}nd`
  if (value % 10 === 3) return `${value}rd`
  return `${value}th`
}

// The controls live in Library so opening a game doesn't discard the report.
export function useInsightControls() {
  const [scope, setScope] = useState<InsightScope | null>(null)
  const [benchmark, setBenchmark] = useState<InsightBenchmark>('peers')
  const [activeTab, setActiveTab] = useState<InsightTab>('overview')
  const [page, setPage] = useState(0)
  const scroll = useRef(0)
  return {
    scope,
    setScope,
    benchmark,
    setBenchmark,
    activeTab,
    setActiveTab,
    page,
    setPage,
    scroll
  }
}
const DEFAULT_SCOPE: InsightScope = {
  accountPuuid: '',
  champion: '',
  role: '',
  queueId: '420',
  sampleMode: 'matches',
  sampleValue: 100
}

function SamplePicker({
  scope,
  update
}: {
  scope: InsightScope
  update: (patch: Partial<InsightScope>) => void
}) {
  const { sampleMode, sampleValue } = scope
  const [custom, setCustom] = useState<InsightSampleMode | null>(null)
  const [draft, setDraft] = useState(String(sampleValue))
  const value = Number(draft)
  const valid = Number.isInteger(value) && value >= 1 && value <= 1000
  if (custom)
    return (
      <form
        className="pi-custom"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) {
            update({ sampleMode: custom, sampleValue: value })
            setCustom(null)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setCustom(null)
        }}
      >
        <label>
          Last {custom === 'days' ? 'days' : 'games'} (1–1000)
          <input
            autoFocus
            type="number"
            min={1}
            max={1000}
            step={1}
            required
            value={draft}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        <button disabled={!valid} aria-label="Apply range" title="Apply range">
          <Check size={17} />
        </button>
        <button
          type="button"
          aria-label="Cancel range"
          title="Cancel range"
          onClick={() => setCustom(null)}
        >
          <X size={16} />
        </button>
      </form>
    )
  const presets = sampleMode === 'days' ? DAY_PRESETS : MATCH_PRESETS
  return (
    <label>
      Range
      <select
        value={sampleMode + '-' + sampleValue}
        onChange={(e) => {
          const [mode, size] = e.target.value.split('-')
          if (size === 'custom') {
            setDraft(String(sampleValue))
            setCustom(mode as InsightSampleMode)
          } else update({ sampleMode: mode as InsightSampleMode, sampleValue: Number(size) })
        }}
      >
        {!presets.includes(sampleValue) && (
          <option value={sampleMode + '-' + sampleValue}>
            Last {sampleValue} {sampleMode === 'days' ? 'day' : 'game'}
            {sampleValue === 1 ? '' : 's'}
          </option>
        )}
        {(['matches', 'days'] as const).map((mode) => {
          const unit = mode === 'days' ? 'days' : 'games'
          return (
            <optgroup label={mode === 'days' ? 'By date' : 'By game count'} key={mode}>
              {(mode === 'days' ? DAY_PRESETS : MATCH_PRESETS).map((size) => (
                <option key={size} value={mode + '-' + size}>
                  Last {size} {unit}
                </option>
              ))}
              <option value={mode + '-custom'}>Custom {unit}…</option>
            </optgroup>
          )
        })}
      </select>
    </label>
  )
}

type Axis = ReturnType<typeof buildPlayerInsights>['axes'][number]
const AXIS_LINK: Record<string, InsightTab> = {
  laning: 'lane',
  farming: 'lane',
  fighting: 'combat',
  survival: 'combat',
  objectives: 'map',
  vision: 'map'
}

function ProfileChart({ axes }: { axes: Axis[] }) {
  const coord = (i: number, percent: number) => {
    const theta = (i * Math.PI) / 3 - Math.PI / 2
    return [175 + Math.cos(theta) * percent, 134 + Math.sin(theta) * percent]
  }
  const polygon = (scores: number[]) => scores.map((s, i) => coord(i, s).join(',')).join(' ')
  return (
    <svg
      viewBox="0 0 350 268"
      className="pi-radar"
      role="img"
      aria-label="Percentile profile. The dashed line marks the 50th percentile."
    >
      <defs>
        <linearGradient id="profile-shade" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#a686ff" stopOpacity=".65" />
          <stop offset="1" stopColor="#ff62c8" stopOpacity=".19" />
        </linearGradient>
      </defs>
      {[100, 75, 50, 25].map((n) => (
        <polygon
          key={n}
          points={polygon(axes.map(() => n))}
          fill="#9175d208"
          stroke={n === 50 ? '#cdc0f2' : '#574670'}
          strokeDasharray={n === 50 ? '4 4' : undefined}
        />
      ))}
      {axes.map((a, i) => {
        const [x, y] = coord(i, 100)
        const [tx, ty] = coord(i, 118)
        return (
          <g key={a.key}>
            <line x1="175" y1="134" x2={x} y2={y} stroke="#574670" />
            <text x={tx} y={ty + 4} textAnchor={tx < 164 ? 'end' : tx > 186 ? 'start' : 'middle'}>
              {a.label}
            </text>
          </g>
        )
      })}
      <polygon
        points={polygon(axes.map((a) => a.score!))}
        fill="url(#profile-shade)"
        stroke="#e295ff"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      {axes.map((a, i) => {
        const [x, y] = coord(i, a.score!)
        return (
          <circle key={a.key} cx={x} cy={y} r="4" fill="#fff" stroke="#c268ff" strokeWidth="2">
            <title>
              {a.label} · {ordinal(a.score!)} percentile
            </title>
          </circle>
        )
      })}
    </svg>
  )
}
function MatchIcon({ id }: { id: string }) {
  const bundle = useDDragon()
  const src = bundle && championIconUrl(bundle, id)
  const [failed, setFailed] = useState('')
  return (
    <i className="pi-avatar">
      {id.slice(0, 2)}
      {src && src !== failed && (
        <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} />
      )}
    </i>
  )
}
function TrendChart({ definition }: { definition: TrendDefinition }): JSX.Element {
  const width = 260
  const height = 92
  const inset = 9
  const [cursor, setCursor] = useState<number | null>(null)
  const values = definition.values.map((item) => item.average)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const range = max - min || 1
  const points = values.map((value, index) => {
    const x = inset + (index / Math.max(1, definition.values.length - 1)) * (width - inset * 2)
    const y =
      min === max ? height / 2 : height - inset - ((value - min) / range) * (height - inset * 2)
    return [x, y] as const
  })
  const pointString = points.map(([x, y]) => `${x},${y}`).join(' ')
  const area =
    points.length > 0
      ? `${inset},${height - inset} ${pointString} ${width - inset},${height - inset}`
      : ''
  const last = points.length - 1
  const index = Math.min(cursor ?? last, last)
  const point = definition.values[index]
  const detail = point
    ? point.dates + ' · ' + point.games + (point.games === 1 ? ' game' : ' games')
    : ''
  const value = point ? definition.format(point.average) : '—'
  return (
    <div className="insights-trend-card">
      <div>
        <span>{definition.label}</span>
        <strong>{value}</strong>
      </div>
      {points.length >= 2 ? (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          tabIndex={0}
          role="slider"
          aria-label={definition.label + ' trend'}
          aria-valuemin={1}
          aria-valuemax={points.length}
          aria-valuenow={index + 1}
          aria-valuetext={detail + ' · ' + value}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') setCursor(Math.max(0, index - 1))
            else if (e.key === 'ArrowRight' || e.key === 'ArrowUp')
              setCursor(Math.min(last, index + 1))
            else if (e.key === 'Home') setCursor(0)
            else if (e.key === 'End') setCursor(last)
            else return
            e.preventDefault()
          }}
          onPointerMove={(e) => {
            const matrix = e.currentTarget.getScreenCTM()
            if (!matrix) return
            const x = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()).x
            setCursor(
              Math.min(last, Math.max(0, Math.round(((x - inset) * last) / (width - 2 * inset))))
            )
          }}
          onPointerLeave={() => setCursor(null)}
          onBlur={() => setCursor(null)}
        >
          <line x1={inset} y1={height / 2} x2={width - inset} y2={height / 2} />
          <polygon points={area} />
          <polyline points={pointString} />
          <line x1={points[index][0]} x2={points[index][0]} y1={inset} y2={height - inset} />
          <circle cx={points[index][0]} cy={points[index][1]} r="3.5" />
        </svg>
      ) : (
        <div className="insights-trend-empty">Not enough games</div>
      )}
      {point && (
        <small>
          <span>{detail}</span>
          <span>{index === last ? 'Latest' : index + 1 + ' / ' + points.length}</span>
        </small>
      )}
    </div>
  )
}

function MetricCards({
  metrics,
  benchmark,
  benchmarkLabel
}: {
  metrics: InsightMetricSummary[]
  benchmark: InsightBenchmark
  benchmarkLabel: string
}): JSX.Element {
  return (
    <div className="insights-category-metrics">
      {metrics.map((metric) => {
        const delta = metricDelta(metric)
        return (
          <div className="insights-category-metric" key={metric.key}>
            <span>{metric.label}</span>
            <strong>{formatMetric(metric)}</strong>
            {benchmark !== 'none' && metric.comparison !== null ? (
              <div>
                <small>
                  {benchmarkLabel}: {formatMetric(metric, metric.comparison)}
                </small>
                {delta && (
                  <b className={delta.good ? 'insights-delta--good' : 'insights-delta--bad'}>
                    {delta.text}
                  </b>
                )}
              </div>
            ) : (
              <small>
                {metric.value === null
                  ? 'No data'
                  : ['laneGold', 'laneCs'].includes(metric.key) && benchmark !== 'previous'
                    ? 'vs role opponent'
                    : benchmark === 'none'
                      ? 'Personal average'
                      : 'No comparison data'}
              </small>
            )}
          </div>
        )
      })}
    </div>
  )
}

function SituationGrid({ patterns }: { patterns: PatternRow[] }): JSX.Element {
  return (
    <div className="insights-pattern-grid">
      {patterns.map((pattern) => (
        <div key={pattern.label}>
          <span>{pattern.label}</span>
          <strong>
            {pattern.winRate === null ? '--' : `${Math.round(pattern.winRate * 100)}%`}
          </strong>
          <small>
            {pattern.games} {pattern.games === 1 ? 'game' : 'games'}
          </small>
          <div>
            <i style={{ width: `${Math.round((pattern.winRate ?? 0) * 100)}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

function PlayerInsights({
  settings,
  matches,
  loading,
  recordingCount,
  onShowMatches,
  onShowRecordings,
  onOpenMatch,
  controls,
  refreshing,
  error,
  onRefresh,
  recordings
}: PlayerInsightsProps): JSX.Element {
  const ddragon = useDDragon()
  const {
    scope: chosenScope,
    setScope,
    activeTab,
    setActiveTab,
    benchmark,
    setBenchmark,
    page,
    setPage,
    scroll
  } = controls
  const defaultScope = useMemo(
    () =>
      matches.length && !matches.some((m) => m.queueId === 420 && m.gameDuration >= 300)
        ? { ...DEFAULT_SCOPE, queueId: '' }
        : DEFAULT_SCOPE,
    [matches]
  )
  const scope = chosenScope ?? defaultScope
  const { champion, accountPuuid, role, queueId } = scope
  const scroller = useRef<HTMLDivElement>(null)
  const pageSize = 6
  useLayoutEffect(() => {
    // The app header returns after the detail view unmounts. Restoring
    // before then would clamp the position to the taller viewport.
    const saved = scroll.current
    const frame = requestAnimationFrame(() => {
      if (scroller.current) scroller.current.scrollTop = saved
    })
    return () => cancelAnimationFrame(frame)
  }, [scroll])
  function update(patch: Partial<InsightScope>) {
    setScope({ ...scope, ...patch })
    setPage(0)
  }
  function goTo(tab: InsightTab) {
    setActiveTab(tab)
    setPage(0)
    if (scroller.current) scroller.current.scrollTop = 0
  }
  function reset() {
    setScope(null)
    setBenchmark('peers')
    goTo('overview')
  }
  const displayName = (id: string) => (ddragon ? championDisplayName(ddragon, id) : id)
  const roleName = (id: string) =>
    ROLE_OPTIONS.find((item) => item.id === id)?.label ?? 'Unassigned'
  const championOptions = useMemo(() => {
    const ids = new Set(
      matches
        .filter((match) => !accountPuuid || match.puuid === accountPuuid)
        .map((match) => match.championName)
    )
    return [...ids].sort((a, b) => {
      const aLabel = ddragon ? championDisplayName(ddragon, a) : a
      const bLabel = ddragon ? championDisplayName(ddragon, b) : b
      return aLabel.localeCompare(bLabel)
    })
  }, [matches, accountPuuid, ddragon])

  const result = useMemo(
    () =>
      buildPlayerInsights(
        matches,
        scope,
        benchmark,
        settings.accounts.map((a) => a.puuid)
      ),
    [matches, scope, benchmark, settings.accounts]
  )
  const selected = result.sample.selected
  const metricsByKey = useMemo(
    () => new Map(result.metrics.map((metric) => [metric.key, metric])),
    [result.metrics]
  )
  const pickMetrics = (...keys: string[]): InsightMetricSummary[] =>
    keys.flatMap((key) => {
      const metric = metricsByKey.get(key)
      return metric ? [metric] : []
    })
  const championBreakdown = useMemo(
    () => breakdownRows(selected, (match) => match.championName).slice(0, 6),
    [selected]
  )
  const roleBreakdown = useMemo(
    () =>
      breakdownRows(selected, (match) =>
        ROLE_OPTIONS.some((o) => o.id === match.teamPosition) ? match.teamPosition : ''
      ).slice(0, 5),
    [selected]
  )
  const matchupBreakdown = useMemo(
    () =>
      breakdownRows(selected, (match) => match.enemyChampionName ?? '')
        .filter((row) => row.games >= 2)
        .slice(0, 6),
    [selected]
  )
  const patterns = useMemo<PatternRow[]>(() => {
    const ownerTeam = (match: MatchHistorySummary): number | null => ownerFor(match)?.teamId ?? null
    const previous = previousResultRates(selected)
    return [
      { label: 'Blue side', ...conditionalWinRate(selected, (match) => ownerTeam(match) === 100) },
      { label: 'Red side', ...conditionalWinRate(selected, (match) => ownerTeam(match) === 200) },
      {
        label: '< 25 min',
        ...conditionalWinRate(selected, (match) => match.gameDuration < 25 * 60)
      },
      {
        label: '25–35 min',
        ...conditionalWinRate(
          selected,
          (match) => match.gameDuration >= 25 * 60 && match.gameDuration <= 35 * 60
        )
      },
      {
        label: '> 35 min',
        ...conditionalWinRate(selected, (match) => match.gameDuration > 35 * 60)
      },
      { label: 'After a win', ...previous.afterWin },
      { label: 'After a loss', ...previous.afterLoss }
    ]
  }, [selected])

  const form = useMemo(() => {
    const newest = selected
    const winRate = (rows: MatchHistorySummary[]): number | null =>
      rows.length ? rows.filter((match) => match.win).length / rows.length : null
    const latestResult = newest[0]?.win ?? false
    let streak = 0
    for (const match of newest) {
      if (match.win !== latestResult) break
      streak += 1
    }
    const buckets = chronologicalGroups(newest, 10).map((rows) => ({
      games: rows.length,
      winRate: winRate(rows) ?? 0
    }))
    return {
      recent10: winRate(newest.slice(0, 10)),
      previous10: winRate(newest.slice(10, 20)),
      streak: `${latestResult ? 'W' : 'L'}${streak}`,
      streakWin: latestResult,
      buckets
    }
  }, [selected])

  const combatTrends = useMemo<TrendDefinition[]>(
    () => [
      {
        label: 'Kills + assists / game',
        values: buildTrend(selected, (match) => match.kills + match.assists),
        format: (value) => value.toFixed(1)
      },
      {
        label: 'Deaths / game',
        values: buildTrend(selected, (match) => match.deaths),
        format: (value) => value.toFixed(1)
      },
      {
        label: 'Damage / min',
        values: buildTrend(selected, (match) =>
          match.damageToChampions === null
            ? null
            : match.damageToChampions / (match.gameDuration / 60)
        ),
        format: (value) => Math.round(value).toLocaleString()
      }
    ],
    [selected]
  )
  const laneTrends = useMemo<TrendDefinition[]>(
    () => [
      {
        label: 'CS / min',
        values: buildTrend(selected, (match) => match.cs / (match.gameDuration / 60)),
        format: (value) => value.toFixed(1)
      },
      {
        label: 'Gold / min',
        values: buildTrend(selected, (match) => match.goldEarned / (match.gameDuration / 60)),
        format: (value) => Math.round(value).toLocaleString()
      },
      {
        label: 'Gold diff / min',
        values: buildTrend(selected, (match) =>
          match.goldDiff === null ? null : match.goldDiff / (match.gameDuration / 60)
        ),
        format: (value) => `${value >= 0 ? '+' : ''}${value.toFixed(1)}`
      }
    ],
    [selected]
  )
  const mapTrends = useMemo<TrendDefinition[]>(
    () => [
      {
        label: 'Objective damage / min',
        values: buildTrend(selected, (match) => {
          const owner = ownerFor(match)
          return owner?.damageToObjectives == null
            ? null
            : owner.damageToObjectives / (match.gameDuration / 60)
        }),
        format: (value) => Math.round(value).toLocaleString()
      },
      {
        label: 'Turret damage / min',
        values: buildTrend(selected, (match) => {
          const owner = ownerFor(match)
          return owner?.damageToTurrets == null
            ? null
            : owner.damageToTurrets / (match.gameDuration / 60)
        }),
        format: (value) => Math.round(value).toLocaleString()
      },
      {
        label: 'Vision / min',
        values: buildTrend(selected, (match) =>
          match.visionScore === null ? null : match.visionScore / (match.gameDuration / 60)
        ),
        format: (value) => value.toFixed(1)
      }
    ],
    [selected]
  )

  const laneSituations = useMemo<PatternRow[]>(
    () => [
      {
        label: 'Positive gold diff',
        ...conditionalWinRate(selected, (match) => (match.goldDiff ?? 0) > 0)
      },
      {
        label: 'Negative gold diff',
        ...conditionalWinRate(selected, (match) => (match.goldDiff ?? 0) < 0)
      },
      {
        label: '8+ CS / min',
        ...conditionalWinRate(selected, (match) => match.cs / (match.gameDuration / 60) >= 8)
      },
      {
        label: '< 6 CS / min',
        ...conditionalWinRate(selected, (match) => match.cs / (match.gameDuration / 60) < 6)
      }
    ],
    [selected]
  )
  const mapSituations = useMemo<PatternRow[]>(
    () => [
      {
        label: 'Took a turret',
        ...conditionalWinRate(selected, (match) => (ownerFor(match)?.turretKills ?? 0) >= 1)
      },
      {
        label: '2+ turrets',
        ...conditionalWinRate(selected, (match) => (ownerFor(match)?.turretKills ?? 0) >= 2)
      },
      {
        label: '12k+ objective damage',
        ...conditionalWinRate(
          selected,
          (match) => (ownerFor(match)?.damageToObjectives ?? 0) >= 12_000
        )
      },
      {
        label: 'Vision score 30+',
        ...conditionalWinRate(selected, (match) => (ownerFor(match)?.visionScore ?? 0) >= 30)
      }
    ],
    [selected]
  )

  const pages = Math.ceil(selected.length / pageSize)
  const currentPage = Math.max(0, Math.min(page, pages - 1))
  const start = currentPage * pageSize
  const wins = selected.filter((m) => m.win).length
  const losses = selected.length - wins
  const comparisonCount = benchmark === 'previous' ? result.previousCount : result.peerCount
  const benchmarkLabel = benchmark === 'previous' ? 'Prior games' : 'Opponents'
  const account = settings.accounts.find((a) => a.puuid === accountPuuid)
  const accountLabel = account
    ? account.gameName
    : settings.accounts.length > 1
      ? 'All accounts'
      : settings.accounts[0]?.gameName
  const rated = result.axes.filter(isRatedAxis)
  const hasRating = rated.length > 0
  const style = describePlayerStyle(rated, result.metrics)
  const title = hasRating
    ? style.title === 'Side-lane pressure specialist'
      ? 'Side-lane pressure'
      : style.title
    : champion
      ? displayName(champion) + ' report'
      : role
        ? roleName(role) + ' report'
        : 'Match summary'
  const split = title.lastIndexOf(' ')
  const benchmarkText =
    (benchmark === 'peers' ? 'same-role opponent' : 'previous game') +
    (comparisonCount === 1 ? '' : 's')
  const note =
    benchmark === 'none'
      ? 'Personal averages only'
      : comparisonCount === 0
        ? benchmark === 'peers'
          ? 'No same-role opponents available'
          : 'No previous games in this range'
        : comparisonCount.toLocaleString() + ' ' + benchmarkText
  const recent = selected.slice(0, 10)
  const headline =
    result.insights[0] ??
    (recent.length === 1
      ? (selected[0].win ? 'Victory' : 'Defeat') + ' as ' + displayName(selected[0].championName)
      : `You won ${recent.filter((m) => m.win).length} of the last ${recent.length} games.`)
  const priorWinRate = metricsByKey.get('winRate')?.comparison
  const record = (match: MatchHistorySummary) =>
    match.championName +
    ' · ' +
    (match.win ? 'Win' : 'Loss') +
    ' · ' +
    match.kills +
    '/' +
    match.deaths +
    '/' +
    match.assists +
    ' · ' +
    new Date(match.gameStartTimestamp).toLocaleDateString()
  const filtersActive =
    Object.entries(defaultScope).some(([k, v]) => scope[k as keyof InsightScope] !== v) ||
    benchmark !== 'peers'
  const gameList = (
    <section className="pi-panel pi-history">
      <div className="pi-heading">
        <h3>Recent games</h3>
        <button className="pi-link" onClick={onShowMatches}>
          All matches <ChevronRight size={15} />
        </button>
      </div>
      <div className="pi-games">
        {selected.slice(start, start + pageSize).map((match) => {
          const linked = recordings.has(match.matchId)
          return (
            <button
              key={match.matchId + match.puuid}
              title={(linked ? 'Play recording' : 'Open match stats') + ' · ' + record(match)}
              onClick={() => onOpenMatch(match)}
            >
              <MatchIcon id={match.championName} />
              <span className="pi-game-name">
                <b>{displayName(match.championName)}</b>
                <small>
                  {match.enemyChampionName
                    ? 'vs ' + displayName(match.enemyChampionName)
                    : roleName(match.teamPosition)}
                </small>
              </span>
              <span className="pi-game-kda">
                {match.kills} / {match.deaths} / {match.assists}
                <small>{((match.cs * 60) / match.gameDuration).toFixed(1)} CS/min</small>
              </span>
              <span className={match.win ? 'pi-win' : 'pi-loss'}>
                {match.win ? 'Victory' : 'Defeat'}
                <small>
                  {new Date(match.gameStartTimestamp).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric'
                  })}
                </small>
              </span>
              {linked ? (
                <VideoIcon size={16} aria-label="Play recording" />
              ) : (
                <ChevronRight size={16} aria-label="Open stats" />
              )}
            </button>
          )
        })}
      </div>
      {pages > 1 && (
        <div className="pi-pages">
          <button
            className="pi-more"
            disabled={!currentPage}
            onClick={() => setPage(currentPage - 1)}
          >
            Newer
          </button>
          <small aria-live="polite">
            {start + 1}–{Math.min(start + pageSize, selected.length)} of {selected.length}
          </small>
          <button
            className="pi-more"
            disabled={currentPage + 1 === pages}
            onClick={() => setPage(currentPage + 1)}
          >
            Older
          </button>
        </div>
      )}
    </section>
  )

  return (
    <div
      className="player-insights-view"
      ref={scroller}
      onScroll={(e) => {
        scroll.current = e.currentTarget.scrollTop
      }}
    >
      <div className="pi-report">
        <header className="pi-top">
          <h2>Player insights</h2>
          <div className="pi-nav">
            <div className="library-mode-tabs" role="group" aria-label="Library view">
              <button
                className="library-mode-tab library-mode-tab--active"
                aria-pressed="true"
                onClick={() => goTo('overview')}
              >
                <Activity size={16} /> Insights
              </button>
              <button className="library-mode-tab" onClick={onShowMatches}>
                <History size={16} /> Matches <span>{matches.length.toLocaleString()}</span>
              </button>
              <button className="library-mode-tab" onClick={onShowRecordings}>
                <VideoIcon size={16} /> Recordings <span>{recordingCount.toLocaleString()}</span>
              </button>
            </div>
            <button
              className="pi-refresh"
              aria-label="Refresh match history"
              title="Refresh match history"
              disabled={refreshing || loading}
              onClick={onRefresh}
            >
              <RefreshCw className={refreshing || loading ? 'spin' : ''} size={17} />
            </button>
          </div>
        </header>
        {error && <p role="alert">{error}</p>}
        <section className="pi-filters" aria-label="Insight filters">
          {settings.accounts.length > 1 && (
            <label>
              Account
              <select
                value={accountPuuid}
                onChange={(e) => update({ accountPuuid: e.target.value, champion: '' })}
              >
                <option value="">All accounts</option>
                {settings.accounts.map((a) => (
                  <option key={a.puuid} value={a.puuid}>
                    {a.gameName}#{a.tagLine}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Champion
            <select value={champion} onChange={(e) => update({ champion: e.target.value })}>
              <option value="">All champions</option>
              {championOptions.map((id) => (
                <option key={id} value={id}>
                  {displayName(id)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Role
            <select value={role} onChange={(e) => update({ role: e.target.value })}>
              <option value="">All roles</option>
              {ROLE_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Queue
            <select value={queueId} onChange={(e) => update({ queueId: e.target.value })}>
              <option value="">All queues</option>
              {QUEUE_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <SamplePicker
            key={chosenScope === null ? 'default' : 'edited'}
            scope={scope}
            update={update}
          />
          <label>
            Compare with
            <select
              value={benchmark}
              onChange={(e) => setBenchmark(e.target.value as InsightBenchmark)}
            >
              <option value="peers">Role opponents</option>
              <option value="previous">Previous games</option>
              <option value="none">No comparison</option>
            </select>
          </label>
          <button
            className="pi-reset"
            title="Reset filters"
            disabled={!filtersActive}
            onClick={reset}
          >
            <RotateCcw size={15} />
            Reset
          </button>
        </section>
        {loading && !matches.length ? (
          <p role="status">Loading saved matches…</p>
        ) : !selected.length ? (
          <section className="pi-empty pi-panel">
            <Activity size={32} />
            <h3>{matches.length ? 'No games match these filters' : 'No saved matches yet'}</h3>
            <p>
              {matches.length
                ? 'Try a wider range or another queue. Games shorter than five minutes are excluded.'
                : 'Refresh your history to load recent games for your linked accounts.'}
            </p>
            {matches.length ? (
              <button
                onClick={() => {
                  reset()
                  setScope({ ...DEFAULT_SCOPE, queueId: '' })
                }}
              >
                Show all queues
              </button>
            ) : (
              <button onClick={onRefresh} disabled={refreshing}>
                Refresh matches
              </button>
            )}
          </section>
        ) : (
          <>
            <section className="pi-hero">
              <div className="pi-story">
                <svg viewBox="0 0 440 220" preserveAspectRatio="none" aria-hidden="true">
                  {Array.from({ length: 18 }, (_, i) => (
                    <path
                      key={i}
                      d={`M${i * 10} 235 Q 295 ${205 - i * 6} 340 ${146 - i * 6} T 500 ${80 - i * 6}`}
                    />
                  ))}
                </svg>
                <div className="pi-kicker">
                  {accountLabel} <span> / </span> {selected.length}{' '}
                  {selected.length === 1 ? 'game' : 'games'}
                </div>
                <h3>
                  {title.slice(0, split)} <em>{title.slice(split + 1)}</em>
                </h3>
                <p>{headline}</p>
                <div className="pi-date">
                  <CalendarDays size={14} />
                  {sampleDateRange(selected)}
                </div>
              </div>
              <div className="pi-performance">
                <div className="pi-totals">
                  <div className="pi-record">
                    <span>Win rate</span>
                    <strong>
                      {Math.round((wins / selected.length) * 100)}
                      <small>%</small>
                    </strong>
                    <div>
                      <b className="pi-win">{wins}W</b>
                      <b className="pi-loss">{losses}L</b>
                      {priorWinRate != null && (
                        <small className="pi-prior">Prior {Math.round(100 * priorWinRate)}%</small>
                      )}
                    </div>
                  </div>
                  {pickMetrics('kda', 'csPerMin', 'laneGold').map((metric) => {
                    const delta = metricDelta(metric)
                    return (
                      <div key={metric.key}>
                        <span>{metric.label}</span>
                        <strong>
                          {metric.value === null
                            ? '—'
                            : metric.format === 'signed' && Math.abs(metric.value) < 0.05
                              ? '0.0'
                              : formatMetric(metric)}
                        </strong>
                        <small>
                          {delta ? (
                            <span
                              className={
                                delta.text === 'Even' ? '' : delta.good ? 'pi-win' : 'pi-loss'
                              }
                            >
                              {delta.text} <i>vs {benchmark === 'previous' ? 'prior' : 'peers'}</i>
                            </span>
                          ) : metric.value === null ? (
                            'No role data'
                          ) : metric.key === 'laneGold' ? (
                            'vs role opponent'
                          ) : (
                            'Average'
                          )}
                        </small>
                      </div>
                    )
                  })}
                </div>
                <div className="pi-strip">
                  <span>Last {recent.length}</span>
                  <div>
                    {recent
                      .slice()
                      .reverse()
                      .map((m) => (
                        <button
                          key={m.matchId + m.puuid}
                          onClick={() => onOpenMatch(m)}
                          className={m.win ? 'pi-win' : 'pi-loss'}
                          aria-label={record(m)}
                          title={record(m)}
                        >
                          {m.win ? 'W' : 'L'}
                        </button>
                      ))}
                  </div>
                  <span>
                    {form.streak.slice(1) === '1'
                      ? form.streakWin
                        ? 'Latest win'
                        : 'Latest loss'
                      : form.streak.slice(1) + (form.streakWin ? ' wins' : ' losses') + ' in a row'}
                  </span>
                </div>
              </div>
            </section>
            <div className="pi-sections">
              <nav className="pi-tabs" aria-label="Analysis sections">
                {INSIGHT_TABS.map((tab) => (
                  <button
                    key={tab.key}
                    aria-pressed={activeTab === tab.key}
                    onClick={() => setActiveTab(tab.key)}
                  >
                    {tab.icon}
                    {tab.label}
                  </button>
                ))}
              </nav>
              <div className="pi-context">
                {comparisonCount ? 'Compared with ' : ''}
                {note}
              </div>
            </div>
            {activeTab === 'overview' && (
              <>
                <div className="pi-overview">
                  <section className="pi-panel">
                    <div className="pi-heading">
                      <h3>Performance profile</h3>
                      <span>{hasRating ? 'Percentiles' : 'Averages'}</span>
                    </div>
                    <div className="pi-profile">
                      {hasRating && rated.length === 6 && <ProfileChart axes={result.axes} />}
                      <div className="pi-axes">
                        {result.axes.map((a) => {
                          const score = rated.includes(a) ? a.score : null
                          return (
                            <button
                              key={a.key}
                              onClick={() => goTo(AXIS_LINK[a.key])}
                              title={
                                a.comparisonLabel
                                  ? 'Median of ' +
                                    a.comparisonCount +
                                    ' results · ' +
                                    a.comparisonLabel
                                  : 'View details'
                              }
                            >
                              <span>
                                <b>{a.label}</b>
                                <small>{a.valueLabel}</small>
                              </span>
                              {score !== null ? (
                                <>
                                  <span className="pi-track">
                                    <i style={{ width: score + '%' }} />
                                  </span>
                                  <strong>{ordinal(score)}</strong>
                                </>
                              ) : (
                                <small>
                                  {benchmark === 'none'
                                    ? 'Details'
                                    : a.comparisonCount < 10 || a.sampleCount < 10
                                      ? 'Limited data'
                                      : 'Unavailable'}
                                </small>
                              )}
                              <ChevronRight size={15} />
                            </button>
                          )
                        })}
                      </div>
                    </div>
                    <p className="pi-caption">
                      {hasRating
                        ? 'Your averages are ranked against individual games. The center mark is the median. Fewer deaths rank higher.'
                        : 'Select a category to explore its underlying stats.'}
                    </p>
                  </section>
                  {gameList}
                </div>
              </>
            )}
            {activeTab === 'combat' && (
              <div className="insights-tab-panel">
                <section className="insights-category-header">
                  <div>
                    <span className="insights-category-icon">
                      <Swords size={22} />
                    </span>
                    <div>
                      <span className="insights-eyebrow">Combat identity</span>
                      <h3>Damage, involvement, and survival</h3>
                      <p>
                        How often you join fights, how much damage you supply, and what those fights
                        cost you.
                      </p>
                    </div>
                  </div>
                </section>
                <MetricCards
                  metrics={pickMetrics(
                    'kda',
                    'damagePerMin',
                    'killParticipation',
                    'teamDamageShare',
                    'deaths',
                    'soloKills'
                  )}
                  benchmark={benchmark}
                  benchmarkLabel={benchmarkLabel}
                />
                <section className="insights-section-block">
                  <div className="insights-section-heading">
                    <div>
                      <span className="insights-eyebrow">
                        Oldest to newest · Hover or use arrow keys
                      </span>
                      <h3>Combat trend</h3>
                    </div>
                  </div>
                  <div className="insights-trend-grid">
                    {combatTrends.map((definition) => (
                      <TrendChart key={definition.label} definition={definition} />
                    ))}
                  </div>
                </section>
              </div>
            )}

            {activeTab === 'lane' && (
              <div className="insights-tab-panel">
                <section className="insights-category-header">
                  <div>
                    <span className="insights-category-icon">
                      <Coins size={22} />
                    </span>
                    <div>
                      <span className="insights-eyebrow">Lane & economy</span>
                      <h3>Resources, leads, and scaling</h3>
                      <p>
                        Whether you collect resources efficiently and finish games ahead of the
                        opposing laner.
                      </p>
                    </div>
                  </div>
                </section>
                <MetricCards
                  metrics={pickMetrics('csPerMin', 'goldPerMin', 'laneGold', 'laneCs')}
                  benchmark={benchmark}
                  benchmarkLabel={benchmarkLabel}
                />
                <section className="insights-section-block">
                  <div className="insights-section-heading">
                    <div>
                      <span className="insights-eyebrow">
                        Oldest to newest · Hover or use arrow keys
                      </span>
                      <h3>Economy trend</h3>
                    </div>
                  </div>
                  <div className="insights-trend-grid">
                    {laneTrends.map((definition) => (
                      <TrendChart key={definition.label} definition={definition} />
                    ))}
                  </div>
                </section>
                <section className="insights-card">
                  <div className="insights-section-heading">
                    <div>
                      <span className="insights-eyebrow">Outcomes</span>
                      <h3>Win rate by economy</h3>
                    </div>
                  </div>
                  <SituationGrid patterns={laneSituations} />
                </section>
              </div>
            )}

            {activeTab === 'map' && (
              <div className="insights-tab-panel">
                <section className="insights-category-header">
                  <div>
                    <span className="insights-category-icon">
                      <MapPinned size={22} />
                    </span>
                    <div>
                      <span className="insights-eyebrow">Map impact</span>
                      <h3>Structures, objectives, and information</h3>
                      <p>
                        How effectively your time on the map becomes lasting pressure for the team.
                      </p>
                    </div>
                  </div>
                </section>
                <MetricCards
                  metrics={pickMetrics(
                    'objectiveDamage',
                    'turretDamage',
                    'turretKills',
                    'visionPerMin',
                    'controlWards'
                  )}
                  benchmark={benchmark}
                  benchmarkLabel={benchmarkLabel}
                />
                <section className="insights-section-block">
                  <div className="insights-section-heading">
                    <div>
                      <span className="insights-eyebrow">
                        Oldest to newest · Hover or use arrow keys
                      </span>
                      <h3>Map-impact trend</h3>
                    </div>
                  </div>
                  <div className="insights-trend-grid">
                    {mapTrends.map((definition) => (
                      <TrendChart key={definition.label} definition={definition} />
                    ))}
                  </div>
                </section>
                <section className="insights-card">
                  <div className="insights-section-heading">
                    <div>
                      <span className="insights-eyebrow">Conversion</span>
                      <h3>Win rate by map stats</h3>
                    </div>
                  </div>
                  <SituationGrid patterns={mapSituations} />
                </section>
              </div>
            )}

            {activeTab === 'patterns' && (
              <div className="insights-tab-panel">
                <div className="insights-analysis-grid">
                  <section className="insights-card insights-form-card">
                    <div className="insights-section-heading">
                      <div>
                        <span className="insights-eyebrow">Momentum</span>
                        <h3>Recent form</h3>
                      </div>
                      <TrendingUp size={18} />
                    </div>
                    <div className="insights-form-summary">
                      <div>
                        <strong>
                          {form.recent10 === null ? '--' : `${Math.round(form.recent10 * 100)}%`}
                        </strong>
                        <span>Last {recent.length}</span>
                      </div>
                      <div>
                        <strong>
                          {form.previous10 === null
                            ? '--'
                            : `${Math.round(form.previous10 * 100)}%`}
                        </strong>
                        <span>
                          Previous {Math.min(10, Math.max(0, selected.length - 10)) || 'games'}
                        </span>
                      </div>
                      <div>
                        <strong
                          className={form.streakWin ? 'insights-win-text' : 'insights-loss-text'}
                        >
                          {form.streak}
                        </strong>
                        <span>Current streak</span>
                      </div>
                    </div>
                    <div
                      className="insights-form-chart"
                      aria-label="Win rate from oldest to newest groups"
                    >
                      {form.buckets.map((bucket, index) => (
                        <div key={index} title={bucket.games + ' games'}>
                          <i style={{ height: `${bucket.winRate * 100}%` }} />
                          <small>{Math.round(bucket.winRate * 100)}%</small>
                        </div>
                      ))}
                    </div>
                    <div className="insights-chart-axis">
                      <span>Older</span>
                      <span>Newer</span>
                    </div>
                  </section>
                  <section className="insights-card insights-pattern-card">
                    <div className="insights-section-heading">
                      <div>
                        <span className="insights-eyebrow">Situations</span>
                        <h3>When you win</h3>
                      </div>
                    </div>
                    <SituationGrid patterns={patterns} />
                  </section>
                </div>
                <div className="insights-breakdown-grid">
                  <section className="insights-card insights-table-card">
                    <div className="insights-section-heading">
                      <div>
                        <span className="insights-eyebrow">Champion pool</span>
                        <h3>Most played champions</h3>
                      </div>
                    </div>
                    <div className="insights-compact-table">
                      <div className="insights-table-header">
                        <span>Champion</span>
                        <span>Games</span>
                        <span>Win rate</span>
                        <span>KDA</span>
                      </div>
                      {championBreakdown.map((row) => (
                        <button
                          key={row.key}
                          onClick={() => {
                            update({ champion: row.key })
                            goTo('overview')
                          }}
                        >
                          <MatchIcon id={row.key} />
                          <strong>
                            {ddragon ? championDisplayName(ddragon, row.key) : row.key}
                          </strong>
                          <span>{row.games}</span>
                          <span
                            className={
                              row.winRate >= 0.5 ? 'insights-win-text' : 'insights-loss-text'
                            }
                          >
                            {Math.round(row.winRate * 100)}%
                          </span>
                          <span>{row.kda.toFixed(1)}</span>
                          <ChevronRight size={14} />
                        </button>
                      ))}
                    </div>
                  </section>
                  <section className="insights-card insights-table-card">
                    <div className="insights-section-heading">
                      <div>
                        <span className="insights-eyebrow">Lane matchups</span>
                        <h3>Most faced opponents</h3>
                      </div>
                    </div>
                    <div className="insights-compact-table">
                      <div className="insights-table-header">
                        <span>Opponent</span>
                        <span>Games</span>
                        <span>Win rate</span>
                        <span>KDA</span>
                      </div>
                      {matchupBreakdown.length ? (
                        matchupBreakdown.map((row) => (
                          <div className="insights-static-row" key={row.key}>
                            <MatchIcon id={row.key} />
                            <strong>
                              {ddragon ? championDisplayName(ddragon, row.key) : row.key}
                            </strong>
                            <span>{row.games}</span>
                            <span
                              className={
                                row.winRate >= 0.5 ? 'insights-win-text' : 'insights-loss-text'
                              }
                            >
                              {Math.round(row.winRate * 100)}%
                            </span>
                            <span>{row.kda.toFixed(1)}</span>
                          </div>
                        ))
                      ) : (
                        <p className="insights-table-empty">
                          Play at least two games against the same champion to see matchup results.
                        </p>
                      )}
                    </div>
                  </section>
                  <section className="insights-card insights-table-card">
                    <div className="insights-section-heading">
                      <div>
                        <span className="insights-eyebrow">Positions</span>
                        <h3>Role performance</h3>
                      </div>
                    </div>
                    <div className="insights-compact-table">
                      <div className="insights-table-header insights-role-header">
                        <span>Role</span>
                        <span>Games</span>
                        <span>Win rate</span>
                        <span>CS/min</span>
                      </div>
                      {!roleBreakdown.length && (
                        <p className="insights-table-empty">
                          Role data is unavailable for these games.
                        </p>
                      )}
                      {roleBreakdown.map((row) => (
                        <button
                          className="insights-role-row"
                          key={row.key}
                          onClick={() => {
                            update({ role: row.key })
                            goTo('overview')
                          }}
                        >
                          <strong>
                            {ROLE_OPTIONS.find((option) => option.id === row.key)?.label ?? row.key}
                          </strong>
                          <span>{row.games}</span>
                          <span
                            className={
                              row.winRate >= 0.5 ? 'insights-win-text' : 'insights-loss-text'
                            }
                          >
                            {Math.round(row.winRate * 100)}%
                          </span>
                          <span>{row.csPerMin.toFixed(1)}</span>
                          <ChevronRight size={14} />
                        </button>
                      ))}
                    </div>
                  </section>
                </div>
                {gameList}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
export default PlayerInsights
