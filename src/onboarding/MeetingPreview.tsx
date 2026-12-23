import type { Home } from '../../contracts/onboarding-v1.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import { serializeNavSearch } from '../ui/navigation.ts'

export function formatMeetingParticipants(
  participants: readonly string[],
): string {
  const cleaned = participants.map((p) => p.trim()).filter(Boolean)
  return cleaned.length > 0
    ? cleaned.join(' · ')
    : 'No planning participants yet.'
}

export function formatMeetingBudget(
  meeting: Pick<Home['meeting'], 'spend' | 'tokens'>,
): string {
  const spend = meeting.spend
    ? `$${meeting.spend} reserved`
    : 'No spend cap'
  const tokens = meeting.tokens
    ? `${meeting.tokens.toLocaleString('en-US')} tokens reserved`
    : 'No token cap'
  return `${spend} · ${tokens} per participant.`
}

export type MeetingPreviewProps = {
  meeting: Home['meeting']
  onReviewLimits?: () => void
  projectId?: string
  leadText?: string
  suffixText?: string
  showHelpTip?: boolean
}

export function MeetingPreview({
  meeting,
  onReviewLimits,
  projectId = '',
  leadText = '',
  suffixText = '',
  showHelpTip = true,
}: MeetingPreviewProps) {
  const blocked = meeting.blockers.length > 0
  const registryHref = serializeNavSearch({ tab: 'registry', projectId }) || '?tab=registry'

  return (
    <>
      <p>
        <strong>{formatMeetingParticipants(meeting.participants)}</strong>
      </p>
      {blocked ? (
        <>
          <h3>Before you start</h3>
          <ul>
            {meeting.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
          {onReviewLimits ? (
            <button type="button" className="btn" onClick={onReviewLimits}>
              Review team and limits
            </button>
          ) : (
            <a className="btn" href={registryHref}>
              Review team and limits
            </a>
          )}
        </>
      ) : (
        <div className="intake-note">
          {leadText}
          {formatMeetingBudget(meeting)}
          {suffixText}
          {showHelpTip && (
            <>
              {' '}
              <HelpTip
                label="Per-run reservations"
                content="Each participant reserves up to this amount from the project budget while running. Leaving a cap at 0 means no cap is enforced for that limit."
              />
            </>
          )}
        </div>
      )}
    </>
  )
}
