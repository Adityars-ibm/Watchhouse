import type {
  DeliveryStage,
  DeliveryTraceRecord,
  PullRequestCandidate,
} from '../../contracts/delivery-v1.ts'
import { deliveryStageLabels } from './validation.ts'

export type StageFilter = 'all' | DeliveryStage

export const STAGE_FILTER_OPTIONS: ReadonlyArray<{
  value: StageFilter
  label: string
}> = [
  { value: 'all', label: 'All stages' },
  { value: 'spec_pr', label: deliveryStageLabels.spec_pr },
  { value: 'implementation_pr', label: deliveryStageLabels.implementation_pr },
  { value: 'merge_queue', label: deliveryStageLabels.merge_queue },
  { value: 'archived', label: deliveryStageLabels.archived },
  { value: 'rolled_back', label: deliveryStageLabels.rolled_back },
]

export function filterTracesByStage(
  traces: readonly DeliveryTraceRecord[],
  stage: StageFilter,
): DeliveryTraceRecord[] {
  if (stage === 'all') return [...traces]
  return traces.filter((t) => t.stage === stage)
}

export function TraceList({
  traces,
  totalCount,
  candidates,
  stageFilter,
  onStageFilterChange,
  selectedChangeId,
  onSelect,
}: {
  traces: DeliveryTraceRecord[]
  totalCount: number
  candidates: PullRequestCandidate[]
  stageFilter: StageFilter
  onStageFilterChange: (stage: StageFilter) => void
  selectedChangeId: string | null
  onSelect: (changeId: string) => void
}) {
  return (
    <aside className="delivery-sidebar" aria-label="Delivery traces">
      <div className="delivery-stage-filter-bar">
        <label className="delivery-field delivery-stage-filter">
          <span>Stage</span>
          <select
            aria-label="Filter delivery traces by stage"
            value={stageFilter}
            onChange={(e) => onStageFilterChange(e.target.value as StageFilter)}
          >
            {STAGE_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <span className="delivery-stage-count muted">
          {traces.length}/{totalCount}
        </span>
      </div>

      {traces.length === 0 ? (
        <div className="delivery-sidebar-empty">
          <p className="delivery-empty">No traces match this stage filter.</p>
          {stageFilter !== 'all' && (
            <button
              type="button"
              className="btn delivery-btn-compact"
              onClick={() => onStageFilterChange('all')}
            >
              Show all stages
            </button>
          )}
        </div>
      ) : (
        traces.map((trace) => {
          const selected = selectedChangeId === trace.changeId
          const primaryCandidate = candidates.find(
            (c) => c.changeId === trace.changeId,
          )
          return (
            <button
              key={trace.changeId}
              className={'delivery-trace-item' + (selected ? ' active' : '')}
              aria-current={selected ? 'true' : undefined}
              onClick={() => onSelect(trace.changeId)}
            >
              <div className="delivery-line spread">
                <span className="delivery-chip">{trace.projectName}</span>
                <span
                  className={`delivery-badge delivery-stage-${trace.stage}`}
                >
                  {deliveryStageLabels[trace.stage]}
                </span>
              </div>
              <strong>{trace.title}</strong>
              <div className="delivery-line muted">
                <code className="delivery-mono">{trace.changeId}</code>
                <span>·</span>
                <code className="delivery-mono">{trace.parentIssueId}</code>
              </div>
              <div className="delivery-line spread delivery-trace-foot">
                <small>
                  {trace.implementationPrsMerged}/{trace.implementationPrsTotal}{' '}
                  impl merged
                </small>
                {primaryCandidate && (
                  <small
                    className={`delivery-flag-${primaryCandidate.peerReviewCheck}`}
                  >
                    dam/peer-review: {primaryCandidate.peerReviewCheck}
                  </small>
                )}
              </div>
            </button>
          )
        })
      )}
    </aside>
  )
}
