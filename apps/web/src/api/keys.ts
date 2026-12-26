/** Names of the lists and documents in the query cache. */
export const qk = {
  health: ['health'] as const,
  projects: ['projects'] as const,
  project: (id: string) => ['project', id] as const,
  assets: ['assets'] as const,
  assetUsage: ['assets', 'usage'] as const,
  jobs: ['jobs'] as const,
  packs: ['packs'] as const,
  trends: ['trends'] as const,
  system: ['system'] as const,
  devices: ['devices'] as const,
  remote: ['remote'] as const,
  updates: ['updates'] as const,
  assistLog: ['assistLog'] as const,
}
