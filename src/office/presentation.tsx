import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  BriefcaseBusiness,
  CodeXml,
  FlaskConical,
  Maximize,
  Minus,
  Monitor,
  Plus,
  Presentation,
  ShieldCheck,
  X,
} from 'lucide-react'
import { beaver, character, floor, compactFloor } from '../art.ts'

export const rooms = [
  'Management',
  'Research lab',
  'Design room',
  'Backend',
  'UI studio',
  'Code review',
]
const roomIcons = [
  BriefcaseBusiness,
  FlaskConical,
  Presentation,
  CodeXml,
  Monitor,
  ShieldCheck,
]
export const colors = [
  '#ffc569',
  '#66d6c5',
  '#c3a1ff',
  '#80bbff',
  '#fa9cb9',
  '#86db9a',
]

type LoungeSpot = {
  x: number
  y: number
  cx: number
  cy: number
  group: string
  label: string
  seated: boolean
  flip: boolean
}

export const LOUNGE_SPOTS: readonly LoungeSpot[] = [
  { x: 28, y: 147, cx: 48, cy: 147, group: 'west-sofa', label: 'West sofa', seated: true, flip: false },
  { x: 47, y: 147, cx: 88, cy: 147, group: 'west-sofa', label: 'West sofa', seated: true, flip: true },
  { x: 411, y: 147, cx: 232, cy: 147, group: 'east-sofa', label: 'East sofa', seated: true, flip: false },
  { x: 430, y: 147, cx: 272, cy: 147, group: 'east-sofa', label: 'East sofa', seated: true, flip: true },
  { x: 261, y: 151, cx: 140, cy: 297, group: 'coffee-bar', label: 'Coffee bar', seated: false, flip: false },
  { x: 326, y: 151, cx: 180, cy: 297, group: 'coffee-bar', label: 'Coffee bar', seated: false, flip: true },
  { x: 66, y: 147, cx: 128, cy: 147, group: 'west-sofa', label: 'West sofa', seated: true, flip: true },
  { x: 449, y: 147, cx: 192, cy: 147, group: 'east-sofa', label: 'East sofa', seated: true, flip: true },
  { x: 181, y: 151, cx: 64, cy: 297, group: 'water-cooler', label: 'Water cooler', seated: false, flip: false },
  { x: 202, y: 151, cx: 104, cy: 297, group: 'water-cooler', label: 'Water cooler', seated: false, flip: true },
]

export type LoungePlacement = LoungeSpot & {
  id: string
  spotIndex: number
  talkingWith: string[]
}

export function assignLoungeSpots(
  idleAgents: ReadonlyArray<{ id: string; name: string }>,
): Map<string, LoungePlacement> {
  const placed: Array<LoungePlacement & { name: string }> = []
  const byGroup = new Map<string, Array<{ id: string; name: string }>>()

  for (let i = 0; i < idleAgents.length; i++) {
    const agent = idleAgents[i]
    const spotIndex = i % LOUNGE_SPOTS.length
    const spot = LOUNGE_SPOTS[spotIndex]
    const entry: LoungePlacement & { name: string } = {
      ...spot,
      id: agent.id,
      name: agent.name,
      spotIndex,
      talkingWith: [],
    }
    placed.push(entry)
    const list = byGroup.get(spot.group) ?? []
    list.push({ id: agent.id, name: agent.name })
    byGroup.set(spot.group, list)
  }

  const map = new Map<string, LoungePlacement>()
  for (const entry of placed) {
    const peers = byGroup.get(entry.group) ?? []
    const talkingWith = peers
      .filter((p) => p.id !== entry.id)
      .map((p) => p.name)
    const { name: _name, ...placement } = entry
    map.set(entry.id, { ...placement, talkingWith })
  }
  return map
}

const LOUNGE_CHAT_LINES = [
  'Syncing up',
  'Ready to build',
  'Checking notes',
  'Coffee break',
  'Any blockers?',
  'All clear',
]

function shortenSpeech(raw: string, maxLen = 22): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

export function Pixel({ look }: { look?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    look == null ? beaver(ref.current!) : character(ref.current!, look)
  }, [look])
  return <canvas aria-hidden ref={ref} />
}

type Person = {
  id: string
  name: string
  look: number
  room: number
  paused?: boolean
  stale?: boolean
  title: string
  dot: string
  state?: string
  task?: string | null
}
export function OfficeFloor({
  agents,
  openRoom,
  openAgent,
  paused,
  legend,
}: {
  agents: Person[]
  openRoom: (id: number) => void
  openAgent: (id: string) => void
  paused: boolean
  legend: ReactNode
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [zoom, setZoom] = useState(1)
  const [full, setFull] = useState(false)
  const [chatTick, setChatTick] = useState(0)
  const [compact, resize] = useState(window.innerWidth <= 650)
  useEffect(() => {
    const update = () => resize(window.innerWidth <= 650)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  useLayoutEffect(() => {
    ;(compact ? compactFloor : floor)(ref.current!)
  }, [compact])
  useEffect(() => {
    if (paused) return
    const timer = setInterval(() => setChatTick((t) => t + 1), 4000)
    return () => clearInterval(timer)
  }, [paused])
  const unitX = compact ? 3.2 : 4.8,
    unitY = compact ? 4.27 : 3
  useEffect(() => {
    function esc(e: KeyboardEvent) {
      if (e.key === 'Escape') setFull(false)
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [])

  const loungeAgents = useMemo(
    () => agents.filter((a) => a.room < 0),
    [agents],
  )
  const loungeMap = useMemo(
    () => assignLoungeSpots(loungeAgents.map((a) => ({ id: a.id, name: a.name }))),
    [loungeAgents],
  )
  const loungeGroups = useMemo(() => {
    const groups = new Map<string, string[]>()
    for (const a of loungeAgents) {
      const spot = loungeMap.get(a.id)
      if (!spot) continue
      const list = groups.get(spot.group) ?? []
      list.push(a.id)
      groups.set(spot.group, list)
    }
    return groups
  }, [loungeAgents, loungeMap])

  const getRoomSpeech = (a: Person): string | null => {
    if (paused || a.paused) return null
    if (a.state === 'blocked') return 'Needs you!'
    if (a.state === 'running') {
      return a.task ? shortenSpeech(a.task) : 'Working…'
    }
    return null
  }

  const getLoungeSpeech = (a: Person, spot: LoungePlacement): string | null => {
    if (paused || a.paused) return null
    const peers = loungeGroups.get(spot.group) ?? []
    if (peers.length > 1) {
      const speakerId = peers[chatTick % peers.length]
      if (speakerId !== a.id) return null
      const lineIndex = (chatTick + spot.spotIndex) % LOUNGE_CHAT_LINES.length
      return LOUNGE_CHAT_LINES[lineIndex]
    }
    if ((chatTick + spot.spotIndex) % 3 === 0) {
      return chatTick % 2 === 0 ? 'On standby' : 'Ready'
    }
    return null
  }

  const visibleLoungeAgents = loungeAgents.slice(0, LOUNGE_SPOTS.length)
  const extraLoungeCount = Math.max(0, loungeAgents.length - LOUNGE_SPOTS.length)

  return (
    <div className={'map ' + (full ? 'full ' : '') + (paused ? 'stopped' : '')}>
      <div className="viewport">
        <div
          className={compact ? 'scene compact' : 'scene'}
          style={{ width: 100 * zoom + '%' }}
        >
          <canvas className="floor" ref={ref} aria-label="Office floor" />
          {rooms.map((name, i) => {
            const Icon = roomIcons[i],
              group = agents.filter((a) => a.room === i)
            const x = (i % (compact ? 2 : 3)) * 160,
              y = compact ? Math.floor(i / 2) * 150 : i < 3 ? 0 : 173
            return (
              <div key={i}>
                <button
                  className="room"
                  style={{
                    left: (x + 80) / unitX + '%',
                    top: (y + 18) / unitY + '%',
                    color: colors[i],
                  }}
                  onClick={() => openRoom(i)}
                >
                  <Icon />
                  {name}
                </button>
                {group.slice(0, 3).map((a, j) => {
                  const n = group.length
                  const cx =
                    n === 1
                      ? i === 0 || i === 2
                        ? 80
                        : 48
                      : n === 2
                        ? 48 + j * 64
                        : 33 + j * 47
                  const speech = getRoomSpeech(a)
                  return (
                    <button
                      key={a.id}
                      onClick={() => openAgent(a.id)}
                      className={'person ' + (a.paused ? 'off' : '')}
                      style={{
                        left: (x + cx) / unitX + '%',
                        top: (y + 92) / unitY + '%',
                        animationDelay: -a.look * 0.27 + 's',
                      }}
                      title={a.name + ' · ' + a.title}
                      aria-label={a.name + ' · ' + a.title}
                    >
                      {speech && (
                        <i className="speech" aria-hidden="true">
                          {speech}
                        </i>
                      )}
                      <Pixel look={a.look} />
                      <span>
                        <i className={'dot ' + a.dot} />
                        {a.name}
                        {a.stale && ' · Stale'}
                      </span>
                    </button>
                  )
                })}
                {group.length > 3 && (
                  <button
                    className="more"
                    style={{
                      top: (y + 34) / unitY + '%',
                      left: (x + 120) / unitX + '%',
                    }}
                    onClick={() => openRoom(i)}
                  >
                    +{group.length - 3}
                  </button>
                )}
              </div>
            )
          })}
          {visibleLoungeAgents.map((a) => {
            const spot = loungeMap.get(a.id)
            if (!spot) return null
            const sx = compact ? spot.cx : spot.x
            const sy = compact ? spot.cy : spot.y
            const speech = getLoungeSpeech(a, spot)
            const classes = [
              'person',
              'lounging',
              spot.seated ? 'seated' : '',
              spot.flip ? 'flip-x' : '',
              a.paused ? 'off' : '',
            ]
              .filter(Boolean)
              .join(' ')
            const locationLabel =
              spot.talkingWith.length > 0
                ? `${spot.label} · Chatting with ${spot.talkingWith.join(', ')}`
                : spot.seated
                  ? `Seated on ${spot.label}`
                  : `At ${spot.label}`
            return (
              <button
                key={a.id}
                onClick={() => openAgent(a.id)}
                className={classes}
                style={{
                  left: sx / unitX + '%',
                  top: sy / unitY + '%',
                  animationDelay: -a.look * 0.31 + 's',
                }}
                title={`${a.name} · ${locationLabel}`}
                aria-label={`${a.name} · ${locationLabel}`}
              >
                {speech && (
                  <i className="speech" aria-hidden="true">
                    {speech}
                  </i>
                )}
                <Pixel look={a.look} />
                <span>
                  <i className={'dot ' + a.dot} />
                  {a.name}
                  {a.stale && ' · Stale'}
                </span>
              </button>
            )
          })}
          {extraLoungeCount > 0 && (
            <button
              className="more"
              style={{
                top: (compact ? 140 : 142) / unitY + '%',
                left: (compact ? 160 : 240) / unitX + '%',
              }}
              onClick={() => openRoom(-1)}
              aria-label={`${extraLoungeCount} more agents lounging`}
            >
              +{extraLoungeCount}
            </button>
          )}
          <div className="office-snowfall" aria-hidden="true">
            {[
              { left: '3%', delay: '0s', duration: '9s', size: 2 },
              { left: '8%', delay: '3.2s', duration: '11s', size: 3 },
              { left: '12%', delay: '1.5s', duration: '10s', size: 2 },
              { left: '17%', delay: '4.6s', duration: '12s', size: 2 },
              { left: '22%', delay: '0.7s', duration: '9.6s', size: 3 },
              { left: '27%', delay: '2.9s', duration: '11.4s', size: 2 },
              { left: '31%', delay: '5.1s', duration: '10.2s', size: 2 },
              { left: '36%', delay: '1.8s', duration: '12.4s', size: 3 },
              { left: '41%', delay: '0.4s', duration: '9.4s', size: 2 },
              { left: '46%', delay: '3.8s', duration: '11.2s', size: 2 },
              { left: '51%', delay: '2.1s', duration: '9.8s', size: 3 },
              { left: '56%', delay: '4.9s', duration: '10.8s', size: 2 },
              { left: '61%', delay: '1.1s', duration: '11.6s', size: 2 },
              { left: '66%', delay: '3.4s', duration: '9.2s', size: 3 },
              { left: '70%', delay: '0.6s', duration: '10.6s', size: 2 },
              { left: '75%', delay: '2.5s', duration: '12.1s', size: 2 },
              { left: '80%', delay: '4.2s', duration: '9.5s', size: 3 },
              { left: '84%', delay: '1.6s', duration: '11.0s', size: 2 },
              { left: '89%', delay: '3.9s', duration: '10.4s', size: 2 },
              { left: '93%', delay: '0.9s', duration: '9.7s', size: 3 },
              { left: '97%', delay: '2.7s', duration: '11.8s', size: 2 },
              { left: '48%', delay: '5.8s', duration: '10.5s', size: 2 },
            ].map((flake, idx) => (
              <span
                key={idx}
                className="office-snowflake"
                style={{
                  left: flake.left,
                  width: `${flake.size}px`,
                  height: `${flake.size}px`,
                  animationDelay: flake.delay,
                  animationDuration: flake.duration,
                }}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="mapbar">
        {legend}
        <div className="zoom">
          <button
            aria-label="Zoom out"
            onClick={() => setZoom(Math.max(1, zoom - 0.25))}
            disabled={zoom === 1}
          >
            <Minus />
          </button>
          <button onClick={() => setZoom(1)}>{zoom * 100}%</button>
          <button
            aria-label="Zoom in"
            disabled={zoom === 2}
            onClick={() => setZoom(Math.min(2, zoom + 0.25))}
          >
            <Plus />
          </button>
          <button
            aria-label={full ? 'Exit full screen' : 'Full screen'}
            onClick={() => setFull(!full)}
          >
            {full ? <X /> : <Maximize />}
          </button>
        </div>
      </div>
    </div>
  )
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(event) => {
        event.stopPropagation()
        event.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
      aria-label={title}
    >
      <div className="dialog">
        <div className="row spread">
          <h2>{title}</h2>
          <button className="square" onClick={close} aria-label="Close">
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
