/** Shared clipboard write + transient copied-state feedback for chat actions. */
import { onBeforeUnmount, shallowRef } from 'vue'

export function useCopyFeedback<K>(duration = 1500) {
  const copied = shallowRef<K | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  onBeforeUnmount(() => {
    if (timer) clearTimeout(timer)
  })

  async function copyText(value: string, key: K): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(value)
      copied.value = key
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        copied.value = null
      }, duration)
      return true
    }
    catch {
      copied.value = null
      return false
    }
  }

  function isCopied(key: K): boolean {
    return copied.value === key
  }

  return { copied, copyText, isCopied }
}
