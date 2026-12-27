import { requireAdmin } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { listPromptNames, loadPrompt, promptsDir } from '@/server/services/workshop/prompts/loader'

export default defineApiHandler(async (event) => {
  requireAdmin(event)
  const names = listPromptNames()
  return {
    dir: promptsDir(),
    prompts: names.map(name => ({
      name,
      content: (() => {
        try {
          return loadPrompt(name)
        }
        catch {
          return ''
        }
      })(),
    })),
  }
})
