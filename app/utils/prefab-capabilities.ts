export interface Capability {
  kind: 'tool' | 'plugin-tool' | 'skill' | 'mcp-tool'
  id: string
  version?: string
  required?: boolean
  label?: string
}
export type CapabilityId = Pick<Capability, 'kind' | 'id'>
export interface CatalogEntry extends Capability {
  enabled: boolean
  disableModelInvocation?: boolean
  reviewStatus?: 'approved' | 'pending' | 'rejected'
  description?: string
  origin?: string
  roles?: string[]
  baseline?: boolean
  aliases?: string[]
}
export interface CapabilitySelection {
  capabilityMode: 'all' | 'selected'
  capabilities: Capability[]
  excludedCapabilities: CapabilityId[]
}

/** Old drafts and templates are allowlists. Only a blank form starts in inheritance mode. */
export function initialSelection(draft?: Partial<CapabilitySelection>): CapabilitySelection {
  return {
    capabilityMode: draft?.capabilityMode ?? (draft ? 'selected' : 'all'),
    capabilities: (draft?.capabilities ?? []).map(c => ({ ...c })),
    excludedCapabilities: (draft?.excludedCapabilities ?? []).map(({ kind, id }) => ({ kind, id })),
  }
}

function keyOf(ref: CapabilityId) {
  return `${ref.kind}:${ref.id}`
}

/** Resolve legacy aliases for display only. Saving another field must never rewrite a pin. */
export function capabilityRows(catalog: CatalogEntry[], selection: CapabilitySelection) {
  const entries = new Map(catalog.map(c => [keyOf(c), c]))
  const aliases = new Map<string, string>()
  for (const [key, c] of entries) {
    if (c.kind === 'plugin-tool') aliases.set(`tool:${c.id}`, key)
    for (const id of c.aliases ?? []) aliases.set(`${c.kind}:${id}`, key)
  }
  const resolve = (ref: CapabilityId) => {
    const key = keyOf(ref)
    return entries.has(key) ? key : aliases.get(key) ?? key
  }
  const includes = new Map<string, Capability>()
  for (const ref of selection.capabilities) {
    const key = resolve(ref)
    if (!includes.has(key) || ref.required) includes.set(key, ref)
  }
  const excludes = new Map(selection.excludedCapabilities.map(c => [resolve(c), c]))
  const keys = new Set([...entries.keys(), ...includes.keys(), ...excludes.keys()])
  return [...keys].map((key) => {
    const pin = includes.get(key)
    const exclusion = excludes.get(key)
    const current = entries.get(key)
    const entry: CatalogEntry = current ?? { ...(pin ?? exclusion!), enabled: false }
    const inherited = selection.capabilityMode === 'all' || !!entry.baseline
    const included = !exclusion && (inherited || !!pin)
    const drifted = !!current && !!pin?.version && pin.version !== current.version
    const available = entry.enabled && !entry.disableModelInvocation && (!entry.reviewStatus || entry.reviewStatus === 'approved') && !drifted
    return { key, entry, pin, exclusion, inherited, included, drifted, available, missing: !current }
  })
}

export type CapabilityRow = ReturnType<typeof capabilityRows>[number]

/** Edits store only explicit references and exclusions. Newly discovered entries follow the mode. */
export function editCapability(
  selection: CapabilitySelection,
  row: CapabilityRow,
  action: 'include' | 'exclude' | 'require' | 'optional' | 'pin' | 'reset',
): CapabilitySelection {
  const { entry, pin, inherited } = row
  const { kind, id, version } = entry
  // Old catalogs listed plugin tools twice. Editing a row must remove both forms together.
  const matches = (c: CapabilityId) => (c.kind === kind && (c.id === id || entry.aliases?.includes(c.id)))
    || (kind === 'plugin-tool' && c.kind === 'tool' && c.id === id)
  const capabilities = selection.capabilities.filter(c => !matches(c))
  const excludedCapabilities = selection.excludedCapabilities.filter(c => !matches(c))
  if (action === 'exclude' && inherited) excludedCapabilities.push({ kind, id })
  if ((action === 'include' && !inherited) || action === 'pin' || action === 'require' || action === 'optional') {
    if (pin && (action === 'require' || action === 'optional')) {
      // Preserve legacy references and hashes when only changing required status.
      capabilities.push(...selection.capabilities.filter(matches).map(c => ({ ...c, required: action === 'require' })))
    }
    else {
      const next: Capability = { kind, id }
      if (version && (kind === 'skill' || kind === 'mcp-tool')) next.version = version
      if (action === 'require' || (action === 'pin' && pin?.required)) next.required = true
      capabilities.push(next)
    }
  }
  return { ...selection, capabilities, excludedCapabilities }
}
