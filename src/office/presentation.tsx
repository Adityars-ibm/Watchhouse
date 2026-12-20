import {
  useEffect,
  useLayoutEffect,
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
  const [compact, resize] = useState(window.innerWidth <= 650)
  useEffect(() => {
    const update = () => resize(window.innerWidth <= 650)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  useLayoutEffect(() => {
    ;(compact ? compactFloor : floor)(ref.current!)
  }, [compact])
  const unitX = compact ? 3.2 : 4.8,
    unitY = compact ? 4.27 : 3
  useEffect(() => {
    function esc(e: KeyboardEvent) {
      if (e.key === 'Escape') setFull(false)
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [])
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
