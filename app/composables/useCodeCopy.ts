/**
 * 代码块复制(事件委托单例):mdLite 渲染的 `.code-copy` 按钮点击 →
 * 复制同块 <pre><code> 文本 → 按钮瞬时"已复制"反馈。
 * document 级监听,时间线/lanes/抽屉内任意代码块通用,重复调用幂等。
 * 在注册时取得全局 i18n，点击时按当前语言显示剪贴板操作结果。
 */
let installed = false

export function useCodeCopy(): void {
  if (installed || typeof document === 'undefined') return
  const { t } = useI18n({ useScope: 'global' })
  installed = true
  const feedback = new WeakMap<HTMLButtonElement, { original: string, timer: number }>()
  document.addEventListener('click', async (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest?.('.code-copy')
    if (!(btn instanceof HTMLButtonElement)) return
    const block = btn.closest('.code-block')
    const code = block?.querySelector('pre code')?.textContent
    if (code == null) return

    let label: string
    try {
      await navigator.clipboard.writeText(code)
      label = t('common.copied')
    }
    catch {
      label = t('chat.copyFailed')
    }

    const previous = feedback.get(btn)
    if (previous) window.clearTimeout(previous.timer)
    const original = previous?.original ?? btn.textContent
    btn.textContent = label
    const timer = window.setTimeout(() => {
      btn.textContent = original
      feedback.delete(btn)
    }, 1400)
    feedback.set(btn, { original, timer })
  })
}
