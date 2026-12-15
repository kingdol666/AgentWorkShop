/** Shared a2a.artifact payload accessors (render + duplicate suppression). */

export interface ArtifactPayload {
  artifactId: string
  name?: string
  parts: Array<{ text?: string }>
}

interface ArtifactEventLike {
  type?: string
  payload?: unknown
}

function isArtifactPayload(value: unknown): value is ArtifactPayload {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ArtifactPayload>
  return typeof candidate.artifactId === 'string'
    && Array.isArray(candidate.parts)
    && candidate.parts.every(part => !part || typeof part === 'object')
}

export function artifactFromEvent(event: ArtifactEventLike): ArtifactPayload | null {
  if (event.type !== 'a2a.artifact' || !event.payload || typeof event.payload !== 'object') return null
  const artifact = (event.payload as { artifact?: unknown }).artifact
  return isArtifactPayload(artifact) ? artifact : null
}

export function artifactTextOf(artifact: ArtifactPayload): string {
  return artifact.parts.map(part => part?.text ?? '').join('\n')
}

export function artifactsFromEvents(events: readonly ArtifactEventLike[]): ArtifactPayload[] {
  const out: ArtifactPayload[] = []
  for (const event of events) {
    const artifact = artifactFromEvent(event)
    if (artifact) out.push(artifact)
  }
  return out
}

export function artifactTextFromEvents(events: readonly ArtifactEventLike[]): string {
  return artifactsFromEvents(events).map(artifactTextOf).join('\n').trim()
}

/** The final-answer artifact is named "output"; named deliverables must stay visible. */
export function isOutputArtifactName(name?: string): boolean {
  return !name || name === 'output'
}

export function isOutputArtifact(artifact: ArtifactPayload): boolean {
  return isOutputArtifactName(artifact.name)
}
