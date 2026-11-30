import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

const sourceTemplate = {
  id: 'tpl-src',
  name: '注塑产线模板',
  description: '模板描述',
  scenarioPrompt: '你是注塑产线值守负责人',
  workspace: '',
  leadJson: JSON.stringify({ name: '产线负责人', harness: 'omp', config: { provider: 'ustc' } }),
  membersJson: JSON.stringify([
    { templateId: 'agent-tpl-1', role: 'worker', prefabBindingJson: '' },
    { inline: { name: '数采员', harness: 'mock', config: { role: 'worker' } }, role: 'worker' },
  ]),
  visibility: 'public',
  ownerUserId: 'someone-else',
  createdAt: '2026-11-30T00:00:00.000Z',
  updatedAt: '2026-11-30T00:00:00.000Z',
}

async function makeManager(createCapture: Array<Record<string, unknown>>, opts: { source?: unknown, readable?: boolean } = {}) {
  const { ManagerChannelTemplates } = await import('../server/services/workshop/runtime/manager/channel-templates')
  const manager = Object.create(ManagerChannelTemplates.prototype) as {
    deps: unknown
    requireTemplateReadable: (tpl: unknown, user: unknown, what: string) => void
    assertHarness: (harness: string | undefined) => void
    cloneChannelTemplate: (templateId: string, user: { id: string, role: string }, name: string) => unknown
  }
  manager.deps = {
    repos: {
      channelTemplates: {
        findById: () => opts.source === undefined ? sourceTemplate : opts.source,
        create: (input: Record<string, unknown>) => {
          createCapture.push(input)
          return { ...sourceTemplate, ...input, id: 'tpl-new', createdAt: '', updatedAt: '' }
        },
      },
    },
  }
  if (opts.readable === false) {
    manager.requireTemplateReadable = () => {
      throw new Error('FORBIDDEN')
    }
  }
  else {
    manager.requireTemplateReadable = () => undefined
  }
  return manager
}

test('clone copies template data verbatim into a private copy owned by the operator', async () => {
  const captured: Array<Record<string, unknown>> = []
  const manager = await makeManager(captured)
  const user = { id: 'cloner', role: 'user' }
  manager.cloneChannelTemplate('tpl-src', user, '注塑产线模板-副本')
  assert.equal(captured.length, 1)
  const input = captured[0]!
  assert.equal(input.name, '注塑产线模板-副本')
  assert.equal(input.description, '模板描述')
  assert.equal(input.scenarioPrompt, '你是注塑产线值守负责人')
  assert.equal(input.workspace, '')
  assert.equal(input.visibility, 'private')
  assert.equal(input.ownerUserId, 'cloner')
  // lead/成员(含 Prefab 绑定快照)全量照搬(repo.create 收到对象,序列化由仓储负责)
  assert.deepEqual(input.lead, JSON.parse(sourceTemplate.leadJson))
  assert.deepEqual(input.members, JSON.parse(sourceTemplate.membersJson))
})

test('clone uses server-side default name derived from source when none given', async () => {
  const captured: Array<Record<string, unknown>> = []
  const manager = await makeManager(captured)
  manager.cloneChannelTemplate('tpl-src', { id: 'u', role: 'user' }, `${sourceTemplate.name}-副本`)
  assert.equal(captured[0]!.name, '注塑产线模板-副本')
})

test('clone is denied when the template is not readable to the operator', async () => {
  const captured: Array<Record<string, unknown>> = []
  const manager = await makeManager(captured, { readable: false })
  assert.throws(
    () => manager.cloneChannelTemplate('tpl-src', { id: 'u', role: 'user' }, 'x'),
    /FORBIDDEN/,
  )
  assert.equal(captured.length, 0)
})

test('clone API is fail-closed: spawn policy, mojibake guard, readable template, manager delegation', () => {
  const api = read('server/api/workshop/channel-templates/[id]/clone.post.ts')
  assert.match(api, /cloneSchema = z\.object\(\{\s*name: z\.string\(\)\.min\(1\)\.optional\(\),?\s*\}\)/)
  assert.match(api, /assertNotMojibakeFields\(\{ name \}/)
  assert.match(api, /if \(!tpl\) throw new AppError\(404/)
  assert.match(api, /if \(tpl\.lead\) assertSpawnConfigAllowed\(tpl\.lead\.harness, tpl\.lead\.config, user\)/)
  assert.match(api, /for \(const m of tpl\.members \?\? \[\]\)\s*\{\s*if \('inline' in m\) assertSpawnConfigAllowed/)
  assert.match(api, /manager\.cloneChannelTemplate\(templateId, user, name\)/)
})

test('manager clones with private visibility and delegates to the template repo', () => {
  const mgr = read('server/services/workshop/runtime/manager/channel-templates.ts')
  assert.match(mgr, /cloneChannelTemplate\(templateId: string, user: ActingUser, name: string\)/)
  assert.match(mgr, /cloneChannelTemplate[\s\S]{0,600}requireTemplateReadable\(tpl, user, 'Channel 模板'\)/)
  assert.match(mgr, /cloneChannelTemplate[\s\S]{0,900}validateTemplatePrefabBindings\(lead, members, 'private', user\)/)
  assert.match(mgr, /cloneChannelTemplate[\s\S]{0,1200}visibility: 'private',\s*ownerUserId: user\.id,/)
})

test('template center page exposes the clone action and the api client method', () => {
  const page = read('app/pages/workshop/channel-templates.vue')
  const api = read('app/composables/workshop/useWorkshopApi.ts')
  assert.match(page, /cloneChannelTemplate\(t\.id\)/)
  assert.match(page, /:title="\$t\('ctpl\.cloneTitle'\)"/)
  assert.match(page, /\{\{ \$t\('ctpl\.cloneBtn'\) \}\}/)
  assert.match(page, /const cloning = ref<string \| null>\(null\)/)
  assert.match(api, /cloneChannelTemplate: \(id: string, name\?: string\) =>/)
  assert.match(api, /\/workshop\/channel-templates\/\$\{id\}\/clone/)
})

test('clone i18n keys exist in both locales', () => {
  for (const f of ['i18n/locales/zh-CN.ts', 'i18n/locales/en.ts']) {
    const s = read(f)
    for (const key of ['cloneBtn', 'cloneTitle', 'cloneOk']) {
      assert.match(s, new RegExp(`^\\s+${key}: '`, 'm'), `${f} missing ctpl.${key}`)
    }
  }
})
