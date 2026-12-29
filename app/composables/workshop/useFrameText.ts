import { onScopeDispose, shallowRef, watch } from 'vue'

/** Coalesce bursts before parsing Markdown. Never delay the first text or the final snapshot. */
export function useFrameText(source: () => string, streaming: () => boolean) {
  const shown = shallowRef(source())
  let frame: number | undefined

  function cancel(): void {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }

  watch([source, streaming], ([value, running]) => {
    if (!running || !shown.value || !value || typeof requestAnimationFrame !== 'function') {
      cancel()
      shown.value = value
    }
    else if (frame === undefined) {
      frame = requestAnimationFrame(() => {
        frame = undefined
        shown.value = source()
      })
    }
  })
  onScopeDispose(cancel)
  return shown
}
