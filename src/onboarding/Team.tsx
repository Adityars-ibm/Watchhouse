import { useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  Check,
  ExternalLink,
  Plus,
  Sparkles,
  Undo2,
  UserPlus,
  Users,
} from 'lucide-react'
import type { Home, RuntimeState } from '../../contracts/onboarding-v1.ts'
import type {
  DiscoveredDamAgent,
  PersonaPreset,
  ProfileConfig,
  ProjectBindingConfig,
  ProjectConfig,
  RegistryPlanDiff,
  RegistryPlanRequest,
  RegistryRole,
  RegistrySnapshot,
} from '../../contracts/registry-v1.ts'
import { Pixel } from '../office/presentation.tsx'
import { registryClient, RegistryError } from '../registry/client.ts'
import { same } from '../registry/fixtures.ts'
import { applyEnabled } from '../registry/validation.ts'
import { HelpTip } from '../ui/HelpTip.tsx'
import {
  AGENT_TEMPLATES,
  PARALLEL_SLOT_OPTIONS,
  PRESET_OPTIONS,
  ROLE_OPTIONS,
  generateBobAgentId,
  generateBobProof,
  generateBoundaryId,
  getStarterTeamTemplates,
  parseCsv,
  presetLabel,
  roleLabel,
  slugifyAgent,
  type AgentTemplate,
} from './AgentTemplates.ts'
import { StarterTeam } from './StarterTeam.tsx'

const DEFAULT_L2_SPEND_CAP = 5
const DEFAULT_L2_TOKEN_CAP = 500_000
const DEFAULT_L2_ACTIONS = [
  'observe',
  'plan',
  'implement',
  'review',
  'publish',
] as const

type FormState = {
  templateId: string | 'custom'
  name: string
  role: RegistryRole
  preset: PersonaPreset
  maxConcurrentRuns: number
  reservedReviewPercent: number
  damAgentId: string
  flavourLabel: string
  instructions: string
  boundaryId: string
  proof: string
  voice: string
  workingStyle: string
  reviewLens: string
  values: string
  escalationCues: string
}

function formFromTemplate(template: AgentTemplate | null): FormState {
  if (!template) {
    return {
      templateId: 'custom',
      name: '',
      role: 'backend',
      preset: 'balanced',
      maxConcurrentRuns: 1,
      reservedReviewPercent: 0,
      damAgentId: '',
      flavourLabel: 'General delivery',
      instructions: 'Stay within the approved scope and verify your changes.',
      boundaryId: '',
      proof: '',
      voice: 'Clear and concise',
      workingStyle: 'Small reversible changes backed by tests',
      reviewLens: 'Verify acceptance criteria and edge cases',
      values: 'Evidence, Safety, Simplicity',
      escalationCues: 'Scope change, Missing evidence',
    }
  }
  return {
    templateId: template.id,
    name: template.label,
    role: template.defaultRole,
    preset: template.preset,
    maxConcurrentRuns: 1,
    reservedReviewPercent:
      template.defaultRole === 'qa' || template.defaultRole === 'security'
        ? 20
        : 0,
    damAgentId: '',
    flavourLabel: template.defaultFlavourLabel,
    instructions: template.defaultInstructions,
    boundaryId: '',
    proof: '',
    voice: template.personality.voice,
    workingStyle: template.personality.workingStyle,
    reviewLens: template.personality.reviewLens,
    values: template.personality.values.join(', '),
    escalationCues: template.personality.escalationCues.join(', '),
  }
}

function applyDefaultL2Upgrade(
  draft: RegistryPlanRequest,
  snapshotProject: ProjectConfig | undefined,
  homeId: string,
): { next: RegistryPlanRequest; upgraded: boolean } {
  const hasActiveOnProject = draft.bindings.some(
    (b) => b.projectId === homeId && b.status === 'active',
  )
  if (
    !snapshotProject ||
    snapshotProject.autonomyLevel !== 0 ||
    !hasActiveOnProject
  ) {
    return { next: draft, upgraded: false }
  }
  const nextProjects = draft.projects.map((p) => {
    if (p.id !== homeId || p.autonomyLevel !== 0) return p
    const mergedActions = [
      ...new Set([...p.limits.allowedActions, ...DEFAULT_L2_ACTIONS]),
    ]
    return {
      ...p,
      autonomyLevel: 2 as const,
      limits: {
        ...p.limits,
        maxConcurrentRuns: Math.max(p.limits.maxConcurrentRuns, 2),
        maxSpendUsd:
          p.limits.maxSpendUsd > 0 ? p.limits.maxSpendUsd : DEFAULT_L2_SPEND_CAP,
        maxTokens:
          p.limits.maxTokens > 0 ? p.limits.maxTokens : DEFAULT_L2_TOKEN_CAP,
        allowedActions: mergedActions,
      },
    }
  })
  return {
    next: { ...draft, projects: nextProjects },
    upgraded: true,
  }
}

function usedSets(draft: RegistryPlanRequest) {
  const agentIds = new Set<string>()
  const boundaryIds = new Set<string>()
  const proofs = new Set<string>()
  const profileIds = new Set<string>(draft.profiles.map((p) => p.id))
  const bindingIds = new Set<string>(draft.bindings.map((b) => b.bindingId))
  for (const b of draft.bindings) {
    if (b.status === 'retired') continue
    agentIds.add(b.damAgentId)
    boundaryIds.add(b.isolation.boundaryId)
    if (b.isolation.proof?.trim()) proofs.add(b.isolation.proof.trim())
  }
  return { agentIds, boundaryIds, proofs, profileIds, bindingIds }
}

function uniqueId(prefix: string, slug: string, existing: Set<string>): string {
  const base = `${prefix}-${slug}`
  if (!existing.has(base)) return base
  for (let i = 0; i < 20; i++) {
    const candidate = `${base}-${crypto.randomUUID().replace(/-/g, '').slice(0, 6)}`
    if (!existing.has(candidate)) return candidate
  }
  return `${base}-${Date.now().toString(36)}`
}

export function Team({
  home,
  runtime,
  close,
  registry,
  denied,
}: {
  home: Home
  runtime?: RuntimeState
  close: () => void
  registry: () => void
  denied: () => void
}) {
  const [controller] = useState(() => new AbortController())
  const [api] = useState(() => registryClient(controller.signal))
  const [snapshot, setSnapshot] = useState<RegistrySnapshot>()
  const [draft, setDraft] = useState<RegistryPlanRequest>()
  const [plan, setPlan] = useState<RegistryPlanDiff | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [reuseSelection, setReuseSelection] = useState<
    Record<string, { agentId: string; proof: string }>
  >({})
  const [form, setForm] = useState<FormState>(() =>
    formFromTemplate(AGENT_TEMPLATES[0]),
  )
  const [promotingId, setPromotingId] = useState('')
  const [promoteEvidence, setPromoteEvidence] = useState('')
  const [promoteMissed, setPromoteMissed] = useState('0')
  const [promoteFalsePos, setPromoteFalsePos] = useState('0')
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const isBob = runtime?.provider === 'bob'

  async function run(fn: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await fn()
    } catch (err) {
      if (controller.signal.aborted) return
      if (
        err instanceof RegistryError &&
        (err.status === 401 || err.status === 403)
      ) {
        denied()
        return
      }
      if (err instanceof RegistryError && err.diff) setPlan(err.diff)
      setError(
        err instanceof RegistryError
          ? err.message
          : 'Unable to update team settings.',
      )
    } finally {
      setBusy(false)
    }
  }

  function hydrate(snap: RegistrySnapshot) {
    setSnapshot(snap)
    setDraft({
      expectedRevision: snap.revision,
      projects: [...snap.projects].sort(
        (a, b) => Number(b.id === home.id) - Number(a.id === home.id),
      ),
      profiles: snap.profiles,
      bindings: snap.bindings,
    })
    setPlan(null)
  }

  useEffect(() => {
    void run(async () => {
      const snap = await api.load()
      hydrate(snap)
    })
    return () => controller.abort()
  }, [])

  const snapshotProject = snapshot?.projects.find((p) => p.id === home.id)
  const project = draft?.projects.find((p) => p.id === home.id)

  const activeOnProject = useMemo(
    () =>
      draft?.bindings.filter(
        (b) => b.projectId === home.id && b.status === 'active',
      ) ?? [],
    [draft, home.id],
  )

  const baselineBindingIds = useMemo(
    () =>
      new Set(
        snapshot?.bindings
          .filter((b) => b.projectId === home.id && b.status === 'active')
          .map((b) => b.bindingId) ?? [],
      ),
    [snapshot, home.id],
  )

  const unassignedRemoteAgents = useMemo(() => {
    if (!snapshot || !draft) return []
    const boundIds = new Set(
      draft.bindings
        .filter((b) => b.status !== 'retired')
        .map((b) => b.damAgentId),
    )
    return snapshot.discoveredAgents.filter(
      (a) =>
        !a.disabled &&
        !a.overBudget &&
        !a.alreadyBoundToProjectId &&
        !boundIds.has(a.damAgentId),
    )
  }, [snapshot, draft])

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of draft?.projects ?? []) map.set(p.id, p.name)
    return map
  }, [draft])

  const profileUsage = useMemo(() => {
    const map = new Map<
      string,
      Array<{ projectId: string; projectName: string; bindingId: string; role: RegistryRole }>
    >()
    for (const b of draft?.bindings ?? []) {
      if (b.status === 'retired') continue
      const list = map.get(b.profileId) ?? []
      list.push({
        projectId: b.projectId,
        projectName: projectNameById.get(b.projectId) ?? b.projectId,
        bindingId: b.bindingId,
        role: b.role,
      })
      map.set(b.profileId, list)
    }
    return map
  }, [draft, projectNameById])

  const reusableProfiles = useMemo(() => {
    if (!draft) return []
    const onThisProject = new Set(activeOnProject.map((b) => b.profileId))
    return draft.profiles.filter((p) => !onThisProject.has(p.id))
  }, [draft, activeOnProject])

  const dirty = useMemo(() => {
    if (!snapshot || !draft) return false
    const baseProjects = [...snapshot.projects].sort(
      (a, b) => Number(b.id === home.id) - Number(a.id === home.id),
    )
    return (
      !same(draft.projects, baseProjects) ||
      !same(draft.profiles, snapshot.profiles) ||
      !same(draft.bindings, snapshot.bindings)
    )
  }, [snapshot, draft, home.id])

  const stagedUpgrade = useMemo(() => {
    if (!draft) return null
    return applyDefaultL2Upgrade(draft, snapshotProject, home.id)
  }, [draft, snapshotProject, home.id])

  const stagedAdditionsCount = activeOnProject.filter(
    (b) => !baselineBindingIds.has(b.bindingId),
  ).length

  function stageDraft(next: RegistryPlanRequest, message = '') {
    setDraft(next)
    setPlan(null)
    setError('')
    if (message) setNotice(message)
  }

  function addStarterTeamOnBob() {
    if (!draft || !project) return
    const sets = usedSets(draft)
    const profiles = [...draft.profiles]
    const bindings = [...draft.bindings]
    const templates = getStarterTeamTemplates()
    for (const template of templates) {
      const slug = slugifyAgent(template.slug)
      const profileId = uniqueId('profile', slug, sets.profileIds)
      sets.profileIds.add(profileId)
      const bindingId = uniqueId('binding', slug, sets.bindingIds)
      sets.bindingIds.add(bindingId)
      const damAgentId = generateBobAgentId(slug, sets.agentIds)
      sets.agentIds.add(damAgentId)
      const boundaryId = generateBoundaryId(
        project.id,
        slug,
        sets.boundaryIds,
        true,
      )
      sets.boundaryIds.add(boundaryId)
      const proof = generateBobProof(project.id, slug, sets.proofs)
      sets.proofs.add(proof)

      profiles.push({
        id: profileId,
        name: template.label,
        revision: 0,
        defaultRole: template.defaultRole,
        preset: template.preset,
        skills: [],
        maxConcurrentRuns: 1,
        reservedReviewPercent:
          template.defaultRole === 'qa' || template.defaultRole === 'security'
            ? 20
            : 0,
        personality: { ...template.personality },
      })
      bindings.push({
        bindingId,
        profileId,
        projectId: project.id,
        damAgentId,
        role: template.defaultRole,
        flavour: {
          id: slug,
          version: '1',
          label: template.defaultFlavourLabel,
          instructionsSummary: template.defaultInstructions,
          additionalEvidence: [],
        },
        reviewMode: 'shadow',
        status: 'active',
        pinnedRevision: draft.expectedRevision,
        retiredAt: null,
        retirementReason: null,
        isolation: {
          boundaryId,
          workspaceType: 'sandbox',
          credentialBoundary: 'isolated',
          verified: true,
          proof,
        },
      })
    }
    stageDraft(
      { ...draft, profiles, bindings },
      `Staged starter team (${templates.length} local Bob agents). Click "Save & apply team" to activate.`,
    )
  }

  function addExistingProfile(profile: ProfileConfig) {
    if (!draft || !project) return
    const sets = usedSets(draft)
    const slug = slugifyAgent(profile.name)
    const existingCount = (profileUsage.get(profile.id) ?? []).length
    const neededSlots = existingCount + 1
    const nextMax = Math.max(profile.maxConcurrentRuns, neededSlots)

    let damAgentId: string
    let boundaryId: string
    let proof: string
    let workspaceType: ProjectBindingConfig['isolation']['workspaceType']

    if (isBob) {
      damAgentId = generateBobAgentId(slug, sets.agentIds)
      boundaryId = generateBoundaryId(project.id, slug, sets.boundaryIds, true)
      proof = generateBobProof(project.id, slug, sets.proofs)
      workspaceType = 'sandbox'
    } else {
      const sel = reuseSelection[profile.id]
      const chosen = unassignedRemoteAgents.find(
        (a) => a.damAgentId === sel?.agentId,
      )
      if (!chosen) {
        setError('Select an unassigned remote agent before adding this profile.')
        return
      }
      const enteredProof = sel?.proof?.trim()
      if (!enteredProof) {
        setError(
          'Enter an isolation proof reference (no secrets) for the remote agent.',
        )
        return
      }
      damAgentId = chosen.damAgentId
      boundaryId = generateBoundaryId(project.id, slug, sets.boundaryIds, false)
      proof = enteredProof
      workspaceType = 'container'
    }

    const bindingId = uniqueId('binding', slug, sets.bindingIds)
    const nextProfiles = draft.profiles.map((p) =>
      p.id === profile.id && p.maxConcurrentRuns !== nextMax
        ? { ...p, maxConcurrentRuns: nextMax }
        : p,
    )
    const nextBindings: ProjectBindingConfig[] = [
      ...draft.bindings,
      {
        bindingId,
        profileId: profile.id,
        projectId: project.id,
        damAgentId,
        role: profile.defaultRole,
        flavour: {
          id: slug,
          version: '1',
          label: `${roleLabel(profile.defaultRole)} · ${project.name.slice(0, 24)}`,
          instructionsSummary:
            'Stay within the approved scope and respect project boundaries.',
          additionalEvidence: [],
        },
        reviewMode: 'shadow',
        status: 'active',
        pinnedRevision: draft.expectedRevision,
        retiredAt: null,
        retirementReason: null,
        isolation: {
          boundaryId,
          workspaceType,
          credentialBoundary: 'isolated',
          verified: true,
          proof,
        },
      },
    ]
    const slotMsg =
      nextMax > profile.maxConcurrentRuns
        ? ` Parallel slots bumped ${profile.maxConcurrentRuns} → ${nextMax}.`
        : ''
    stageDraft(
      { ...draft, profiles: nextProfiles, bindings: nextBindings },
      `Staged ${profile.name} on ${project.name}.${slotMsg}`,
    )
  }

  function removeStagedBinding(binding: ProjectBindingConfig) {
    if (!draft) return
    const isNewProfile =
      !snapshot?.profiles.some((p) => p.id === binding.profileId) &&
      draft.bindings.filter(
        (b) => b.profileId === binding.profileId && b.bindingId !== binding.bindingId,
      ).length === 0
    const nextBindings = draft.bindings.filter(
      (b) => b.bindingId !== binding.bindingId,
    )
    let nextProfiles = isNewProfile
      ? draft.profiles.filter((p) => p.id !== binding.profileId)
      : draft.profiles
    // If removing a reused profile that we bumped slots for, restore baseline maxConcurrentRuns if safe.
    if (!isNewProfile && snapshot) {
      const baseProfile = snapshot.profiles.find(
        (p) => p.id === binding.profileId,
      )
      if (baseProfile) {
        const remainingActive = nextBindings.filter(
          (b) => b.status !== 'retired' && b.profileId === binding.profileId,
        ).length
        nextProfiles = nextProfiles.map((p) =>
          p.id === binding.profileId
            ? {
                ...p,
                maxConcurrentRuns: Math.max(
                  baseProfile.maxConcurrentRuns,
                  remainingActive,
                ),
              }
            : p,
        )
      }
    }
    stageDraft({ ...draft, profiles: nextProfiles, bindings: nextBindings })
  }

  function handleCreateAgent(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!draft || !project) return
    const name = form.name.trim()
    if (!name) {
      setError('Give this agent a name.')
      return
    }
    if (form.preset === 'fast' && project.riskTier === 'high') {
      setError(
        'The Fast preset cannot be used on high-risk projects. Choose Balanced or Cautious instead.',
      )
      return
    }

    const sets = usedSets(draft)
    const slug = slugifyAgent(name)
    let damAgentId: string
    let boundaryId: string
    let proof: string
    let workspaceType: ProjectBindingConfig['isolation']['workspaceType']

    if (isBob) {
      damAgentId = generateBobAgentId(slug, sets.agentIds)
      boundaryId =
        form.boundaryId.trim() ||
        generateBoundaryId(project.id, slug, sets.boundaryIds, true)
      proof =
        form.proof.trim() || generateBobProof(project.id, slug, sets.proofs)
      workspaceType = 'sandbox'
    } else {
      const chosen = unassignedRemoteAgents.find(
        (a) => a.damAgentId === form.damAgentId,
      )
      if (!chosen) {
        setError('Select an unassigned remote agent for this new profile.')
        return
      }
      const enteredProof = form.proof.trim()
      if (!enteredProof) {
        setAdvancedOpen(true)
        setError(
          'Open Advanced and enter an isolation proof reference (no secrets) for remote agents.',
        )
        return
      }
      damAgentId = chosen.damAgentId
      boundaryId =
        form.boundaryId.trim() ||
        generateBoundaryId(project.id, slug, sets.boundaryIds, false)
      proof = enteredProof
      workspaceType = 'container'
    }

    const profileId = uniqueId('profile', slug, sets.profileIds)
    const bindingId = uniqueId('binding', slug, sets.bindingIds)
    const newProfile: ProfileConfig = {
      id: profileId,
      name,
      revision: 0,
      defaultRole: form.role,
      preset: form.preset,
      skills: [],
      maxConcurrentRuns: form.maxConcurrentRuns,
      reservedReviewPercent: form.reservedReviewPercent,
      personality: {
        version: '1',
        voice: form.voice.trim() || 'Clear and concise',
        values: parseCsv(form.values).length
          ? parseCsv(form.values)
          : ['Evidence'],
        workingStyle:
          form.workingStyle.trim() || 'Small reversible changes backed by tests',
        reviewLens:
          form.reviewLens.trim() || 'Verify acceptance criteria and edge cases',
        escalationCues: parseCsv(form.escalationCues).length
          ? parseCsv(form.escalationCues)
          : ['Scope change'],
      },
    }
    const newBinding: ProjectBindingConfig = {
      bindingId,
      profileId,
      projectId: project.id,
      damAgentId,
      role: form.role,
      flavour: {
        id: slug,
        version: '1',
        label: form.flavourLabel.trim() || roleLabel(form.role),
        instructionsSummary:
          form.instructions.trim() || 'Stay within the approved scope.',
        additionalEvidence: [],
        ...(form.preset === 'fast' ? { reversibleOnly: true } : {}),
      },
      reviewMode: 'shadow',
      status: 'active',
      pinnedRevision: draft.expectedRevision,
      retiredAt: null,
      retirementReason: null,
      isolation: {
        boundaryId,
        workspaceType,
        credentialBoundary: 'isolated',
        verified: true,
        proof,
      },
    }

    stageDraft(
      {
        ...draft,
        profiles: [...draft.profiles, newProfile],
        bindings: [...draft.bindings, newBinding],
      },
      `Staged ${name} (${roleLabel(form.role)}). Click "Save & apply team" to activate.`,
    )
    setForm((prev) => ({
      ...formFromTemplate(
        prev.templateId === 'custom'
          ? null
          : (AGENT_TEMPLATES.find((t) => t.id === prev.templateId) ?? null),
      ),
      name: '',
      damAgentId: '',
      proof: '',
      boundaryId: '',
    }))
  }

  async function saveAndApply() {
    if (!draft || !stagedUpgrade) return
    const nextDraft = stagedUpgrade.next
    await run(async () => {
      const nextPlan = await api.plan(nextDraft)
      setPlan(nextPlan)
      if (!applyEnabled(nextPlan) || nextPlan.violations.length > 0) {
        setError(
          nextPlan.violations.length > 0
            ? 'Cannot apply yet — fix the policy issues listed below.'
            : nextPlan.hasChanges
              ? 'Apply is blocked by a Registry check. Inspect the full diff in Registry.'
              : 'No changes to apply.',
        )
        return
      }
      const result = await api.apply(
        { ...nextDraft, idempotencyKey: crypto.randomUUID() },
        nextPlan,
      )
      const fresh = await api.load()
      hydrate(fresh)
      setNotice(
        result.noOp
          ? `Team is already up to date (revision ${result.revision}).`
          : `Team saved (revision ${result.revision}).${
              stagedUpgrade.upgraded
                ? ' Project moved to Develop (L2) with default caps ($5 / 500,000 tokens).'
                : ''
            }`,
      )
    })
  }

  function discardDraft() {
    if (!snapshot) return
    hydrate(snapshot)
    setNotice('Discarded unsaved draft changes.')
    setError('')
  }

  function remoteAgentLabel(agent: DiscoveredDamAgent): string {
    return `${agent.displayLabel}${agent.state ? ` (${agent.state})` : ''} · ${agent.damAgentId}`
  }

  const levels = ['Observe', 'Suggest', 'Develop', 'Deliver', 'Operate']

  return (
    <div className="registry intake-team team-roster">
      <div className="team-topbar">
        <div className="team-topbar-meta">
          <span className="team-runtime-pill">
            {isBob ? 'Bob Shell (Local)' : 'Remote server (DAM)'}
          </span>
          {project && (
            <span className="team-level-pill">
              {levels[project.autonomyLevel]} (L{project.autonomyLevel})
            </span>
          )}
        </div>
        <button type="button" className="team-registry-link" onClick={registry}>
          Full policy diff &amp; history in Registry
          <ExternalLink aria-hidden="true" />
        </button>
      </div>

      {error && (
        <div className="team-alert error" role="alert">
          <b>{error}</b>
          {plan && plan.violations.length > 0 && (
            <ul>
              {plan.violations.map((v, i) => (
                <li key={`${v.code}-${i}`}>{v.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {notice && !error && (
        <p className="team-alert ok" role="status">
          {notice}
        </p>
      )}
      {busy && (
        <p className="team-status" role="status">
          Syncing with Registry…
        </p>
      )}

      {snapshot && draft && project && (
        <>
          {/* Section 1: On this project */}
          <section className="team-section" aria-label="On this project">
            <div className="team-section-head">
              <h3>
                <Users aria-hidden="true" />
                On this project · {activeOnProject.length}
                <HelpTip
                  label="Project roster"
                  content="Agents listed here are actively bound to this project. New agents and reviewers start in Shadow review mode (advisory only) until promoted in Registry."
                />
              </h3>
            </div>

            {activeOnProject.length === 0 ? (
              <div className="team-empty">
                <p>No agents are assigned to {home.name} yet.</p>
                {isBob ? (
                  <div className="team-starter-box">
                    <div>
                      <b>Start with the Starter Team preset (5 agents)</b>
                      <small className="field-hint">
                        Engineering Manager, Product Researcher, Spec Architect,
                        Backend Engineer, and QA Reviewer — each gets an
                        isolated local Bob Shell workspace automatically.
                      </small>
                    </div>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy}
                      onClick={addStarterTeamOnBob}
                    >
                      <Sparkles aria-hidden="true" />
                      Add starter team
                    </button>
                  </div>
                ) : (
                  <StarterTeam
                    project={project}
                    agents={snapshot.discoveredAgents}
                    draft={draft}
                    runtime={runtime}
                    stage={(next) =>
                      stageDraft(
                        next,
                        'Starter team staged. Click "Save & apply team" to activate.',
                      )
                    }
                  />
                )}
              </div>
            ) : (
              <div className="team-roster-list">
                {activeOnProject.map((b, i) => {
                  const prof = draft.profiles.find((p) => p.id === b.profileId)
                  const usage = profileUsage.get(b.profileId) ?? []
                  const isNew = !baselineBindingIds.has(b.bindingId)
                  const isPromoting = promotingId === b.bindingId
                  const canPromote = !isNew && b.reviewMode === 'shadow' && b.status === 'active'
                  return (
                    <div
                      className={'team-member-card' + (isNew ? ' staged' : '')}
                      key={b.bindingId}
                    >
                      <Pixel look={i % 10} />
                      <div className="team-member-body">
                        <div className="team-member-title">
                          <b>{prof?.name ?? b.profileId}</b>
                          <span className="rg-tag">{roleLabel(b.role)}</span>
                          {prof && (
                            <span className="rg-tag">
                              {presetLabel(prof.preset)}
                            </span>
                          )}
                          {isNew && <span className="rg-tag ok">Staged</span>}
                        </div>
                        <small className="team-member-meta">
                          {usage.length}/{prof?.maxConcurrentRuns ?? 1} parallel
                          slots ·{' '}
                          {b.reviewMode === 'shadow'
                            ? 'Shadow review'
                            : 'Active review'}{' '}
                          · {b.damAgentId}
                        </small>
                        {isPromoting && (
                          <form
                            style={{ marginTop: 10, display: 'grid', gap: 8 }}
                            onSubmit={(e) => {
                              e.preventDefault()
                              if (!snapshot || dirty || busy) return
                              const evidenceSummary = promoteEvidence.trim()
                              if (!evidenceSummary) {
                                setError('Enter evaluation evidence before approving promotion.')
                                return
                              }
                              const missedDefects = Math.max(0, Math.trunc(Number(promoteMissed) || 0))
                              const falsePositives = Math.max(0, Math.trunc(Number(promoteFalsePos) || 0))
                              void run(async () => {
                                await api.promote(b.bindingId, {
                                  expectedRevision: snapshot.revision,
                                  idempotencyKey: crypto.randomUUID(),
                                  evidenceSummary,
                                  missedDefects,
                                  falsePositives,
                                })
                                const fresh = await api.load()
                                hydrate(fresh)
                                setPromotingId('')
                                setPromoteEvidence('')
                                setPromoteMissed('0')
                                setPromoteFalsePos('0')
                                setNotice(`Promoted ${prof?.name ?? b.profileId} to Active review.`)
                              })
                            }}
                          >
                            <label>
                              <span>Evaluation evidence</span>
                              <input
                                type="text"
                                required
                                value={promoteEvidence}
                                onChange={(e) => setPromoteEvidence(e.target.value)}
                                placeholder="e.g. Shadow review calibration passed."
                              />
                              <small className="field-hint">
                                Summary of shadow review results justifying Active voting access.
                              </small>
                            </label>
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              <label style={{ flex: '1 1 110px' }}>
                                <span>Missed defects</span>
                                <input
                                  type="number"
                                  min={0}
                                  required
                                  value={promoteMissed}
                                  onChange={(e) => setPromoteMissed(e.target.value)}
                                />
                              </label>
                              <label style={{ flex: '1 1 110px' }}>
                                <span>False positives</span>
                                <input
                                  type="number"
                                  min={0}
                                  required
                                  value={promoteFalsePos}
                                  onChange={(e) => setPromoteFalsePos(e.target.value)}
                                />
                              </label>
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button className="btn primary" disabled={busy || dirty} type="submit">
                                Approve promotion
                              </button>
                              <button
                                className="btn"
                                type="button"
                                disabled={busy}
                                onClick={() => setPromotingId('')}
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                      {isNew && (
                        <button
                          type="button"
                          className="team-undo-btn"
                          title="Remove staged agent"
                          disabled={busy}
                          onClick={() => removeStagedBinding(b)}
                        >
                          <Undo2 aria-hidden="true" />
                          Undo
                        </button>
                      )}
                      {canPromote && !isPromoting && (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy || dirty}
                          title={
                            dirty
                              ? 'Save or discard staged team changes before promoting'
                              : 'Promote this agent from Shadow review to Active voting'
                          }
                          onClick={() => {
                            setError('')
                            setPromotingId(b.bindingId)
                            setPromoteEvidence('')
                            setPromoteMissed('0')
                            setPromoteFalsePos('0')
                          }}
                        >
                          Promote
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* Section 2: Add existing agent to this project */}
          <section
            className="team-section"
            aria-label="Add existing agent to this project"
          >
            <div className="team-section-head">
              <h3>
                <UserPlus aria-hidden="true" />
                Add existing agent to this project · {reusableProfiles.length}
                <HelpTip
                  label="Shared profiles across projects"
                  content="Reuse a shared profile across multiple projects in parallel. Watchhouse automatically bumps its parallel slot count when needed while keeping each project's workspace boundary isolated."
                />
              </h3>
              <p className="field-hint">
                Reuse shared agent profiles across multiple projects. Each
                project gets its own isolated workspace and agent ID.
              </p>
            </div>

            {reusableProfiles.length === 0 ? (
              <p className="field-hint">
                No unassigned shared profiles available yet. Create one below or
                all existing profiles are already on {home.name}.
              </p>
            ) : (
              <div className="team-reuse-list">
                {reusableProfiles.map((prof, idx) => {
                  const assigned = profileUsage.get(prof.id) ?? []
                  const needsBump = assigned.length + 1 > prof.maxConcurrentRuns
                  const nextSlots = assigned.length + 1
                  const summary = assigned.length
                    ? `${assigned.map((u) => u.projectName).join(', ')} · ${assigned.length}/${prof.maxConcurrentRuns} slots`
                    : `Unassigned · 0/${prof.maxConcurrentRuns} slots`
                  const sel = reuseSelection[prof.id] ?? {
                    agentId: unassignedRemoteAgents[0]?.damAgentId ?? '',
                    proof: '',
                  }
                  return (
                    <div className="team-reuse-card" key={prof.id}>
                      <Pixel look={(idx + 3) % 10} />
                      <div className="team-reuse-body">
                        <div className="team-member-title">
                          <b>{prof.name}</b>
                          <span className="rg-tag">
                            {roleLabel(prof.defaultRole)}
                          </span>
                          <span className="rg-tag">
                            {presetLabel(prof.preset)}
                          </span>
                        </div>
                        <small className="team-member-meta">{summary}</small>
                        {needsBump && (
                          <small className="team-bump-note">
                            Parallel slots will increase from{' '}
                            {prof.maxConcurrentRuns} → {nextSlots} so this agent
                            can work on both projects.
                          </small>
                        )}
                        {!isBob && (
                          <div className="team-remote-inline">
                            <select
                              aria-label={`Remote agent for ${prof.name}`}
                              value={sel.agentId}
                              onChange={(e) =>
                                setReuseSelection((prev) => ({
                                  ...prev,
                                  [prof.id]: {
                                    ...sel,
                                    agentId: e.target.value,
                                  },
                                }))
                              }
                            >
                              <option value="">
                                Choose unassigned remote agent
                              </option>
                              {unassignedRemoteAgents.map((a) => (
                                <option
                                  key={a.damAgentId}
                                  value={a.damAgentId}
                                >
                                  {remoteAgentLabel(a)}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              placeholder="Isolation proof ref (no secrets)"
                              value={sel.proof}
                              onChange={(e) =>
                                setReuseSelection((prev) => ({
                                  ...prev,
                                  [prof.id]: {
                                    ...sel,
                                    proof: e.target.value,
                                  },
                                }))
                              }
                            />
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn"
                        disabled={
                          busy || (!isBob && !unassignedRemoteAgents.length)
                        }
                        onClick={() => addExistingProfile(prof)}
                      >
                        <Plus aria-hidden="true" />
                        Add to project
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* Section 3: Create agent from template or custom */}
          <section
            className="team-section"
            aria-label="Create agent from template or custom"
          >
            <div className="team-section-head">
              <h3>
                <Sparkles aria-hidden="true" />
                Create agent from template or custom
                <HelpTip
                  label="Agent templates"
                  content="Pick a starter template to pre-fill role, personality preset, and review lens, or choose Custom agent to start from scratch."
                />
              </h3>
              <p className="field-hint">
                Select a template to pre-fill defaults, then customize or stage
                directly.
              </p>
            </div>

            <div
              className="team-templates"
              role="group"
              aria-label="Agent templates"
            >
              {AGENT_TEMPLATES.map((tpl) => {
                const selected = form.templateId === tpl.id
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    className={'team-template-card' + (selected ? ' active' : '')}
                    aria-pressed={selected}
                    onClick={() => setForm(formFromTemplate(tpl))}
                  >
                    <div className="team-template-top">
                      <b>{tpl.label}</b>
                      {selected && <Check aria-hidden="true" />}
                    </div>
                    <small>
                      {roleLabel(tpl.defaultRole)} · {presetLabel(tpl.preset)}
                    </small>
                    <span>{tpl.description}</span>
                  </button>
                )
              })}
              <button
                type="button"
                className={
                  'team-template-card custom' +
                  (form.templateId === 'custom' ? ' active' : '')
                }
                aria-pressed={form.templateId === 'custom'}
                onClick={() => setForm(formFromTemplate(null))}
              >
                <div className="team-template-top">
                  <b>Custom agent</b>
                  {form.templateId === 'custom' && <Check aria-hidden="true" />}
                </div>
                <small>Choose any role &amp; preset</small>
                <span>Start from a blank slate with your own instructions.</span>
              </button>
            </div>

            <form className="team-create-form" onSubmit={handleCreateAgent}>
              <div className="team-field-grid">
                <label>
                  <span>
                    Agent name *{' '}
                    <HelpTip
                      label="Agent name"
                      content="Shown across rooms, inbox requests, and Registry. Reusing this profile on other projects keeps the same name."
                    />
                  </span>
                  <input
                    required
                    maxLength={80}
                    value={form.name}
                    placeholder="e.g. QA Reviewer"
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, name: e.target.value }))
                    }
                  />
                  <small className="field-hint">
                    Human-friendly name shown on project cards and reviews.
                  </small>
                </label>

                <label>
                  <span>
                    Role *{' '}
                    <HelpTip
                      label="Agent role"
                      content="Sets this agent's responsibility in planning rooms and reviews. QA and Security always start in Shadow review mode."
                    />
                  </span>
                  <select
                    value={form.role}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        role: e.target.value as RegistryRole,
                      }))
                    }
                  >
                    {ROLE_OPTIONS.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label} — {r.hint}
                      </option>
                    ))}
                  </select>
                  <small className="field-hint">
                    Default assignment responsibility for this profile.
                  </small>
                </label>
              </div>

              {isBob ? (
                <div className="team-local-note">
                  <span className="rg-tag ok">Bob Shell (Local)</span>
                  <span>
                    A unique local agent ID (
                    <code>bob-{slugifyAgent(form.name || 'agent')}-&hellip;</code>
                    ), workspace boundary, and isolation proof are generated
                    automatically — no env-var editing needed.
                  </span>
                </div>
              ) : (
                <label>
                  <span>
                    Remote runtime agent *{' '}
                    <HelpTip
                      label="Remote runtime agent"
                      content="Select an unassigned discovered agent from your remote server (DAM). Each active binding requires its own agent."
                    />
                  </span>
                  <select
                    required
                    value={form.damAgentId}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        damAgentId: e.target.value,
                      }))
                    }
                  >
                    <option value="">
                      {unassignedRemoteAgents.length
                        ? 'Select unassigned agent'
                        : 'No unassigned remote agents available'}
                    </option>
                    {unassignedRemoteAgents.map((a) => (
                      <option key={a.damAgentId} value={a.damAgentId}>
                        {remoteAgentLabel(a)}
                      </option>
                    ))}
                  </select>
                  <small className="field-hint">
                    Remote agents also require an isolation proof reference
                    under Advanced below.
                  </small>
                </label>
              )}

              <details
                className="team-advanced"
                open={advancedOpen}
                onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
              >
                <summary>
                  Advanced options (preset, slots, flavour, isolation &amp; personality)
                </summary>
                <div className="team-advanced-body">
                  <div className="team-field-grid">
                    <label>
                      <span>
                        Personality preset{' '}
                        <HelpTip
                          label="Personality preset"
                          content="Controls risk posture and working style. Fast is restricted to reversible work on low/medium-risk projects."
                        />
                      </span>
                      <select
                        value={form.preset}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            preset: e.target.value as PersonaPreset,
                          }))
                        }
                      >
                        {PRESET_OPTIONS.map((p) => (
                          <option key={p.value} value={p.value}>
                            {p.label} — {p.hint}
                          </option>
                        ))}
                      </select>
                      <small className="field-hint">
                        {form.preset === 'fast'
                          ? 'Fast marks this binding reversible-only and is blocked on high-risk projects.'
                          : 'Shapes how cautiously this agent proposes and reviews changes.'}
                      </small>
                    </label>

                    <label>
                      <span>
                        Parallel project slots{' '}
                        <HelpTip
                          label="Parallel project slots"
                          content="Maximum number of active project bindings/runs this shared profile can hold simultaneously across all projects."
                        />
                      </span>
                      <select
                        value={form.maxConcurrentRuns}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            maxConcurrentRuns: Number(e.target.value),
                          }))
                        }
                      >
                        {PARALLEL_SLOT_OPTIONS.map((n) => (
                          <option key={n} value={n}>
                            {n}{' '}
                            {n === 1 ? 'project slot' : 'parallel project slots'}
                          </option>
                        ))}
                      </select>
                      <small className="field-hint">
                        Pick 2+ if you plan to share this agent across projects.
                      </small>
                    </label>
                  </div>

                  <div className="team-field-grid">
                    <label>
                      <span>
                        Flavour label{' '}
                        <HelpTip
                          label="Flavour label"
                          content="Short tag describing how this agent is configured for this specific project."
                        />
                      </span>
                      <input
                        value={form.flavourLabel}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            flavourLabel: e.target.value,
                          }))
                        }
                      />
                      <small className="field-hint">
                        Shown beside the role in Registry and project lists.
                      </small>
                    </label>
                    <label>
                      <span>
                        Review reserve (%){' '}
                        <HelpTip
                          label="Review reserve"
                          content="Percent of this agent's capacity held back for peer reviews instead of new implementation tasks."
                        />
                      </span>
                      <select
                        value={form.reservedReviewPercent}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            reservedReviewPercent: Number(e.target.value),
                          }))
                        }
                      >
                        {[0, 10, 20, 30, 50].map((pct) => (
                          <option key={pct} value={pct}>
                            {pct}%
                          </option>
                        ))}
                      </select>
                      <small className="field-hint">
                        Optional capacity reserve for reviewing peer work.
                      </small>
                    </label>
                  </div>

                  <label>
                    <span>
                      Flavour instructions{' '}
                      <HelpTip
                        label="Flavour instructions"
                        content="Project-specific guidance layered on top of this agent's shared profile."
                      />
                    </span>
                    <textarea
                      rows={2}
                      value={form.instructions}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          instructions: e.target.value,
                        }))
                      }
                    />
                    <small className="field-hint">
                      Short instructions scoped only to {home.name}.
                    </small>
                  </label>

                  <div className="team-field-grid">
                    <label>
                      <span>
                        Boundary ID (optional){' '}
                        <HelpTip
                          label="Boundary ID"
                          content="Unique isolation boundary identifier per project. Leave blank to auto-generate."
                        />
                      </span>
                      <input
                        value={form.boundaryId}
                        placeholder="Auto-generated if blank"
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            boundaryId: e.target.value,
                          }))
                        }
                      />
                      <small className="field-hint">
                        Cannot be shared across different projects.
                      </small>
                    </label>
                    <label>
                      <span>
                        Proof reference{' '}
                        {isBob ? '(optional)' : '(required for remote)'}{' '}
                        <HelpTip
                          label="Proof reference"
                          content="Non-secret reference confirming workspace and credential isolation. Auto-generated for local Bob Shell agents."
                        />
                      </span>
                      <input
                        value={form.proof}
                        placeholder={
                          isBob
                            ? 'Auto-generated Bob Shell proof'
                            : 'Ticket ID or audit note (no secrets)'
                        }
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            proof: e.target.value,
                          }))
                        }
                      />
                      <small className="field-hint">
                        Reference only — never paste tokens, keys, or passwords.
                      </small>
                    </label>
                  </div>

                  <div className="team-field-grid">
                    <label>
                      <span>Voice</span>
                      <input
                        value={form.voice}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            voice: e.target.value,
                          }))
                        }
                      />
                    </label>
                    <label>
                      <span>Values (comma separated)</span>
                      <input
                        value={form.values}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            values: e.target.value,
                          }))
                        }
                      />
                    </label>
                  </div>

                  <label>
                    <span>Working style</span>
                    <input
                      value={form.workingStyle}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          workingStyle: e.target.value,
                        }))
                      }
                    />
                  </label>

                  <label>
                    <span>Review lens</span>
                    <input
                      value={form.reviewLens}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          reviewLens: e.target.value,
                        }))
                      }
                    />
                  </label>

                  <label>
                    <span>Escalation cues (comma separated)</span>
                    <input
                      value={form.escalationCues}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          escalationCues: e.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
              </details>

              <div className="team-form-submit">
                <button
                  type="submit"
                  className="btn"
                  disabled={busy || (!isBob && !unassignedRemoteAgents.length)}
                >
                  <Plus aria-hidden="true" />
                  Stage agent on project
                </button>
              </div>
            </form>
          </section>

          {/* One-click Save / Apply bar */}
          {dirty && (
            <div className="team-save-bar">
              <div className="team-save-copy">
                <b>
                  {stagedAdditionsCount > 0
                    ? `${stagedAdditionsCount} staged ${
                        stagedAdditionsCount === 1 ? 'change' : 'changes'
                      } ready to save`
                    : 'Unsaved team changes ready to apply'}
                </b>
                {stagedUpgrade?.upgraded && (
                  <small className="field-hint">
                    Saving will move {home.name} from Observe (L0) to Develop
                    (L2) with default caps ($5 spend / 500,000 tokens, 2
                    concurrent runs) so your team can plan, build, and review.
                  </small>
                )}
              </div>
              <div className="intake-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={discardDraft}
                >
                  Discard changes
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void saveAndApply()}
                >
                  {busy ? 'Saving…' : 'Save & apply team'}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <div className="intake-actions team-footer">
        <button type="button" className="btn" onClick={close}>
          {dirty ? 'Close without saving' : 'Done'}
        </button>
        <button type="button" className="btn" onClick={registry}>
          Open Registry
        </button>
      </div>
    </div>
  )
}
