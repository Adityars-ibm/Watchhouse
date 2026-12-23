import { useState, type FormEvent } from 'react'
import { Dialog } from '../office/presentation.tsx'
import { HelpTip } from '../ui/HelpTip.tsx'
import type {
  RunControlSnapshot,
  ControlRoomId,
} from '../../contracts/run-control-v2.ts'
import { requiresConfirmation, rooms } from './validation.ts'
import { validSubmission, type Intent, type Submission } from './client.ts'

const explanations = {
  pause:
    'Stop new dispatches. Active runs continue until their own state changes.',
  resume: 'Allow eligible queued work to start again within project limits.',
  freeze:
    'Stop new dispatches and writes. In-flight work may remain pending or unknown until the provider confirms its state.',
  unfreeze: 'Allow dispatches and writes under the current project policy.',
  cancel:
    'Request cancellation of this run. A delayed provider response leaves the outcome pending or unknown until confirmed.',
  reconcile:
    'Check the existing provider outcome without submitting another assignment.',
  dispatch:
    'Request a bounded task. An assignment may queue while its profile is at capacity.',
}
export function label(value: string) {
  return value
    .replaceAll('_', ' ')
    .replace(/^./, (x) => x.toUpperCase())
    .replace(/mcp/i, 'MCP')
}

export type BindingOption = {
  bindingId: string
  projectId: string
  label: string
}

export function Controls({
  data,
  intent,
  close,
  send,
  busy = false,
  bindingOptions = [],
}: {
  data: RunControlSnapshot
  intent: Intent
  close: () => void
  send: (req: Submission) => void
  busy?: boolean
  bindingOptions?: BindingOption[]
}) {
  const [error, warn] = useState('')
  const { command, projectId } = intent
  const danger = requiresConfirmation(command)
  const project = data.projects.find((p) => p.projectId === projectId)
  const run =
    intent.kind === 'run'
      ? data.runs.find((r) => r.runId === intent.runId)
      : undefined
  if (!project || (intent.kind === 'run' && !run)) return null
  const optionMap = new Map<string, BindingOption>()
  for (const option of bindingOptions) {
    if (option.projectId === projectId) optionMap.set(option.bindingId, option)
  }
  for (const r of data.runs) {
    if (r.projectId === projectId && !optionMap.has(r.bindingId)) {
      optionMap.set(r.bindingId, {
        bindingId: r.bindingId,
        projectId,
        label: r.bindingId,
      })
    }
  }
  const options = [...optionMap.values()]
  const title =
    label(command) +
    (run ? ' run' : command === 'dispatch' ? ' task' : ' project')
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const read = (key: string) => String(form.get(key) ?? '').trim()
    const idempotencyKey = crypto.randomUUID()
    const common = {
      idempotencyKey,
      reason: read('reason'),
      ...(danger ? { confirmed: true } : {}),
    }
    let request: Submission
    if (intent.kind === 'dispatch') {
      request = {
        kind: 'dispatch',
        projectId,
        body: {
          projectId,
          idempotencyKey,
          taskLabel: read('taskLabel'),
          bindingId: read('bindingId'),
          room: (read('room') as ControlRoomId) || null,
          isReviewTask: form.has('review'),
          ...(read('spend') && { estimatedSpendUsd: Number(read('spend')) }),
          ...(read('tokens') && { estimatedTokens: Number(read('tokens')) }),
        },
      }
    } else if (intent.kind === 'run') {
      request = {
        kind: 'run',
        projectId,
        runId: intent.runId,
        body: { ...common, command: intent.command },
      }
    } else {
      request = {
        kind: 'project',
        projectId,
        body: { ...common, command: intent.command },
      }
    }
    if (!validSubmission(data, request))
      return warn(
        'Check required fields, current permissions and remaining budget.',
      )
    send(request)
  }
  return (
    <Dialog title={title} close={close}>
      <div>
        <b>
          {project.projectName}
          {run && ' · ' + run.taskLabel}
        </b>
        <p>
          {run?.runId ?? projectId} ·{' '}
          {data.source === 'live' ? 'Live control' : 'Fixture preview only'}
        </p>
      </div>
      <p className={danger ? 'notice' : ''}>
        {explanations[command]}{' '}
        <HelpTip
          label="Reconcile vs Cancel vs Freeze"
          content="Reconcile checks an unconfirmed run without re-submitting it. Cancel requests stopping a single run (requires confirmation and reason). Freeze halts dispatches and writes across the whole project (requires confirmation and reason)."
        />
      </p>
      <form className="stack" onSubmit={submit}>
        {intent.kind === 'dispatch' ? (
          <>
            <label>
              Agent / Binding
              {options.length > 0 ? (
                <select
                  name="bindingId"
                  required
                  defaultValue={options[0].bindingId}
                >
                  {options.map((option) => (
                    <option key={option.bindingId} value={option.bindingId}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input name="bindingId" required autoComplete="off" />
              )}
            </label>
            <label>
              Task label
              <input
                name="taskLabel"
                required
                maxLength={140}
                placeholder="Short label without prompts or secrets"
              />
            </label>
            <div className="rc-pair">
              <label>
                Estimated USD
                <input name="spend" type="number" min={0} step="any" />
              </label>
              <label>
                Estimated tokens
                <input name="tokens" type="number" min={0} step={1} />
              </label>
            </div>
            <label>
              Room
              <select name="room">
                <option value="">Unlocated</option>
                {rooms.map((room) => (
                  <option key={room} value={room}>
                    {label(room)}
                  </option>
                ))}
              </select>
            </label>
            <label className="rc-check">
              <input name="review" type="checkbox" /> Review task
            </label>
          </>
        ) : (
          <label>
            Reason
            <input
              name="reason"
              required
              maxLength={240}
              autoComplete="off"
              placeholder="Brief operator reason"
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="row spread">
          <button type="button" className="btn" onClick={close}>
            Go back
          </button>
          <button className={'btn primary' + (danger ? ' rc-risk' : '')} disabled={busy}>
            {busy ? 'Submitting…' : danger ? 'Confirm ' + command : title}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
