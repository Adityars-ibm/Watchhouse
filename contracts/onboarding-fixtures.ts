import type { Portfolio, Report, Home } from './onboarding-v1.ts'
export const empty: Portfolio = {
  schemaVersion: 1,
  revision: 0,
  observing: false,
  runtime: { provider: 'dam', bobAvailable: true, damConfigured: false },
  projects: [],
  repositories: [],
}
export const idea: Home = {
  id: 'alpha',
  name: 'Alpha',
  level: 0,
  goal: 'Reduce duplicate emails',
  review: null,
  meeting: {
    blockers: ['Choose Suggest.'],
    participants: [],
    tokens: 0,
    spend: 0,
    roomId: null,
  },
}
export const imported: Report = {
  repository: { id: '1', name: 'example/alpha' },
  scannedAt: '2026-12-19T09:00:00Z',
  revision: 'a'.repeat(40),
  findings: [
    {
      id: 'f1',
      category: 'Tests',
      text: 'npm test · not run',
      path: 'package.json',
    },
  ],
  gaps: [],
}
export const partial: Report = { ...imported, gaps: ['Issues unavailable'] }
export const denied = { error: 'Access denied.' }
export const stale = { error: 'Review the current revision.' }
