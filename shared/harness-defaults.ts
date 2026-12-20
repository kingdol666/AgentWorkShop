/**
 * Default execution harness shared by server and UI.
 *
 * aw-pi is the in-process, version-pinned native harness and the default
 * project/channel execution engine. `mock` remains an explicit test/demo choice.
 */
export const DEFAULT_HARNESS_ID = 'aw-pi'
/** Unit-test escape hatch for legacy service.create callers that omit a harness. */
export const TEST_FALLBACK_HARNESS_ID = 'mock'
