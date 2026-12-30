import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { postBuildArtifacts, outputAssetsReady } = await import('../cli/core/post-build.mjs')

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'aw-post-build-'))
  const output = join(root, '.output')
  mkdirSync(join(output, 'server', 'chunks', '_'), { recursive: true })
  mkdirSync(join(output, 'server', 'chunks', 'virtual'), { recursive: true })
  writeFileSync(join(output, 'server', 'index.mjs'), 'import \'./chunks/_/nitro.mjs\'; export default \'ready\'')
  mkdirSync(join(root, '.AgentWorkShop', 'prompts'), { recursive: true })
  mkdirSync(join(root, 'shared', 'config'), { recursive: true })
  mkdirSync(join(root, 'server', 'services', 'workshop', 'aml', 'python'), { recursive: true })
  mkdirSync(join(root, 'server', 'services', 'workshop', 'optimization', 'python'), { recursive: true })
  for (const name of ['worker.py', 'problems.py', 'probe.py']) {
    writeFileSync(join(root, 'server', 'services', 'workshop', 'optimization', 'python', name), `# ${name}`)
  }
  mkdirSync(join(root, 'skills', 'demo-skill'), { recursive: true })
  writeFileSync(join(root, 'skills', 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: demo\n---\n')
  mkdirSync(join(root, 'node_modules', 'zod'), { recursive: true })
  writeFileSync(join(root, 'node_modules', 'zod', 'index.js'), 'export const version = "direct-zod"')
  mkdirSync(join(output, 'server', 'node_modules', 'zod'), { recursive: true })
  writeFileSync(join(output, 'server', 'node_modules', 'zod', 'index.js'), 'export const version = "transitive-zod"')
  for (const p of [join(output, 'server', 'chunks', '_', 'nitro.mjs'), join(output, 'server', 'chunks', 'virtual', 'entry.mjs')]) writeFileSync(p, 'export const url = import.meta.url')
  writeFileSync(join(root, '.AgentWorkShop', 'prompts', 'host-tools.json'), '{}')
  writeFileSync(join(root, 'shared', 'config', 'schema.json'), '{}')
  for (const name of ['amlkit.py', 'aml_eval.py', 'requirements.txt', 'train-example.py', 'train-hybrid-example.py']) {
    writeFileSync(join(root, 'server', 'services', 'workshop', 'aml', 'python', name), '')
  }
  return root
}

test('postBuildArtifacts copies and validates all runtime assets', () => {
  const root = fixture()
  try {
    const result = postBuildArtifacts(root)
    assert.ok(result.assets.includes('prompts'))
    assert.ok(result.assets.includes('schema.json'))
    assert.ok(result.assets.includes('aml-python'))
    assert.ok(result.assets.includes('optimizer-python'))
    assert.ok(result.assets.includes('skills'))
    assert.ok(existsSync(join(root, '.output', '.AgentWorkShop', 'optimizer-python', 'worker.py')))
    assert.ok(existsSync(join(root, '.output', 'skills', 'demo-skill', 'SKILL.md')))
    assert.ok(result.assets.includes('zod-direct'))
    assert.match(readFileSync(join(root, '.output', 'server', 'node_modules', 'zod', 'index.js'), 'utf8'), /direct-zod/)
    assert.ok(existsSync(join(root, '.output', '.AgentWorkShop', 'prompts', 'host-tools.json')))
    assert.equal(readFileSync(join(root, '.output', '.AgentWorkShop', 'schema.json'), 'utf8'), '{}')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

function boot(root: string, preload = '1', kernel = '') {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', 'import status from \'./index.mjs\'; console.log(status)'], {
    cwd: join(root, '.output', 'server'),
    env: { AW_PRELOAD_MODULES: preload, AW_PI_KERNEL_MODULE: kernel, SystemRoot: process.env.SystemRoot },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
  })
  assert.equal(result.status, 0, result.stderr)
  return result
}

test('production entry waits for ESM and CJS before Nitro and reuses their caches', () => {
  const root = fixture()
  try {
    const server = join(root, '.output', 'server')
    const pi = '@earendil-works/pi-coding-agent'
    const ai = '@earendil-works/pi-ai'
    for (const name of [pi, ai, 'node-opcua', 'modbus-serial', 'mqtt']) {
      const dir = join(server, 'node_modules', name)
      mkdirSync(dir, { recursive: true })
      if (name === pi) {
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ exports: { import: './index.mjs' } }))
        writeFileSync(join(dir, 'index.mjs'), 'await new Promise(r => setTimeout(r, 30)); console.log(\'loaded pi\')')
      }
      else if (name === ai) {
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ exports: { './api/*': { import: './*.mjs' } } }))
        writeFileSync(join(dir, 'openai-completions.mjs'), `
          await new Promise(r => setTimeout(r, 30))
          console.log('loaded provider')
          export function stream() { throw new Error('preload must never invoke a provider') }
        `)
      }
      else writeFileSync(join(dir, 'index.js'), `console.log('loaded ${name}')`)
    }
    writeFileSync(join(server, 'chunks', '_', 'nitro.mjs'), `
      import { createRequire } from 'node:module'
      console.log('Nitro startup')
      await import('${pi}')
      await import('${ai}/api/openai-completions')
      for (const name of ['node-opcua', 'modbus-serial', 'mqtt']) createRequire(import.meta.url)(name)
    `)
    postBuildArtifacts(root)
    postBuildArtifacts(root)
    assert.equal(outputAssetsReady(root), true)
    const result = boot(root)
    assert.equal(result.stderr, '')
    assert.deepEqual(result.stdout.trim().split(/\r?\n/).filter(line => !line.startsWith('[aw-preload]')), [
      'loaded pi', 'loaded provider', 'loaded node-opcua', 'loaded modbus-serial', 'loaded mqtt', 'Nitro startup', 'ready',
    ])
    const skipped = boot(root, '0')
    assert.match(skipped.stdout, /^Nitro startup/)
    assert.doesNotMatch(skipped.stdout, /aw-preload/)
    const custom = boot(root, '1', 'custom-kernel')
    assert.match(custom.stdout, /Nitro startup\r?\nloaded pi\r?\nloaded provider/)
    assert.doesNotMatch(custom.stdout, /\[aw-preload\] (?:aw-pi|openai-completions)/)
    rmSync(join(server, 'aw-nitro.mjs'))
    assert.equal(outputAssetsReady(root), false)
    assert.throws(() => postBuildArtifacts(root), /aw-nitro.mjs/)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('optional preloads failing never block startup or echo module errors', () => {
  const root = fixture()
  try {
    // Explicit broken exports avoid resolving a globally installed package higher up the path.
    const modules = join(root, '.output', 'server', 'node_modules')
    for (const name of ['@earendil-works/pi-coding-agent', 'mqtt', 'modbus-serial']) {
      mkdirSync(join(modules, name), { recursive: true })
      writeFileSync(join(modules, name, 'package.json'), JSON.stringify({ exports: './absent.js' }))
    }
    const ai = join(modules, '@earendil-works/pi-ai')
    mkdirSync(ai, { recursive: true })
    writeFileSync(join(ai, 'package.json'), JSON.stringify({ exports: { './api/*': './absent.js' } }))
    const dir = join(modules, 'node-opcua')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.js'), 'throw new Error(\'private error details\')')
    postBuildArtifacts(root)
    const result = boot(root)
    assert.match(result.stderr, /aw-pi missing \d+ms/)
    assert.match(result.stderr, /openai-completions missing \d+ms/)
    assert.match(result.stderr, /node-opcua load-failed \d+ms/)
    assert.match(result.stderr, /mqtt missing \d+ms/)
    assert.doesNotMatch(result.stderr, /private error details/)
    assert.equal(result.stdout.trim(), 'ready')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('postBuildArtifacts fails when required runtime assets are missing', () => {
  for (const [label, relative] of [
    ['prompts', '.AgentWorkShop/prompts'],
    ['schema', 'shared/config/schema.json'],
    ['aml-python', 'server/services/workshop/aml/python'],
    ['optimizer-python', 'server/services/workshop/optimization/python'],
    ['skills', 'skills'],
  ]) {
    const root = fixture()
    try {
      rmSync(join(root, relative), { recursive: true, force: true })
      assert.throws(() => postBuildArtifacts(root), new RegExp(label))
    }
    finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('outputAssetsReady requires the server entry plus every runtime asset', () => {
  const root = fixture()
  try {
    writeFileSync(join(root, '.output', 'server', 'index.mjs'), '')
    // 入口存在但资产尚未随产物分发 → 不可启动(旧实现只看 index.mjs 会误判就绪)
    assert.equal(outputAssetsReady(root), false)
    postBuildArtifacts(root)
    assert.equal(outputAssetsReady(root), true)
    rmSync(join(root, '.output', '.AgentWorkShop', 'optimizer-python', 'probe.py'))
    assert.equal(outputAssetsReady(root), false, 'a missing worker file must invalidate the build')
    postBuildArtifacts(root)
    assert.equal(outputAssetsReady(root), true)
    rmSync(join(root, '.output', '.AgentWorkShop', 'aml-python', 'aml_eval.py'))
    assert.equal(outputAssetsReady(root), false, 'a missing evaluator must invalidate the build')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
