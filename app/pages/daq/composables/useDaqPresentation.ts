import { onMounted, ref } from 'vue'
import type { DaqNodeView } from '#shared/daq-protocol'
import { useDaqStream } from '@/app/composables/workshop/useDaqStream'
import { useDcwStream } from '@/app/composables/workshop/useDcwStream'
import { useVisibleInterval } from '@/app/composables/workshop/useVisibleInterval'
import { readingState, type RowState } from '@/app/utils/daq-state'

/** One clock per page. A silent feed must age even if no new frame arrives. */
export function useDaqPresentation() {
  const daq = useDaqStream()
  const dcw = useDcwStream()
  const now = ref(Date.now())
  onMounted(() => {
    useVisibleInterval(() => {
      now.value = Date.now()
    }, 2000, { bgMs: null })
  })

  function rowStateOf(n: DaqNodeView): RowState {
    const active = !dcw.loaded || dcw.error || daq.error ? undefined : dcw.lineStateOf(n.lineId).active
    return readingState(n, active, daq.controller, now.value)
  }

  return { now, rowStateOf }
}
