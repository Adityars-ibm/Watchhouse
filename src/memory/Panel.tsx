import type { ReactNode } from 'react'
import { ArrowLeft, FlaskConical, Radio } from 'lucide-react'
import { Pixel } from '../office/presentation.tsx'

type Props = {
  back: () => void
  title: string
  subtitle: ReactNode
  sourceLabel: string
  liveLabel: string
  live: boolean
  onLive: (live: boolean) => void
  scenarios: readonly string[]
  scenario: string
  onScenario: (scenario: string) => void
  actions?: ReactNode
  children: ReactNode
}

export function Panel(props: Props) {
  const { back, sourceLabel, live, onLive, scenario, onScenario } = props
  return (
    <div className="wh-panel">
      <div className="wh-header">
        <div className="brand">
          <Pixel />
          Watchhouse
        </div>
        <button className="btn" onClick={back}>
          <ArrowLeft /> Office
        </button>
        <div className={'wh-mode' + (live ? ' live' : '')}>
          {live ? <Radio /> : <FlaskConical />}
          <select
            aria-label={sourceLabel + ' source'}
            autoFocus
            value={live ? 'live' : 'fixture'}
            onChange={(e) => onLive(e.target.value === 'live')}
          >
            <option value="fixture">Fixture preview</option>
            <option value="live">{props.liveLabel}</option>
          </select>
        </div>
        {!live && (
          <label>
            Scenario
            <select
              aria-label={sourceLabel + ' scenario'}
              value={scenario}
              onChange={(e) => onScenario(e.target.value)}
            >
              {props.scenarios.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <main>
        <div className="wh-heading">
          <div>
            <h1>{props.title}</h1>
            <div className="wh-description">{props.subtitle}</div>
          </div>
          {props.actions}
        </div>
        {props.children}
      </main>
    </div>
  )
}
