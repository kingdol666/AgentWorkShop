import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync, zipSync } from 'fflate'
import {
  extractUvMemberFromArchive,
  installUv,
  isVenvReady,
  runtimePlatformInfo,
  validateAmlIndex,
  venvMarkerMatchesHost,
  venvMarkerPath,
  venvPythonPath,
} from '../server/services/workshop/aml/python-runtime'
import type { AmlRuntime } from '../server/services/workshop/aml/runtime'

function runtimeFor(root: string): AmlRuntime {
  return {
    root,
    toolsDir: join(root, 'tools'),
    runtimeDir: join(root, 'runtime'),
    venvDir: join(root, '.venv'),
  } as AmlRuntime
}

function tarEntry(name: string, data: Buffer): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header[156] = 0x30
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512)
  return Buffer.concat([header, data, padding])
}

test('only approved HTTPS index URLs with all-public lookups can be passed to a provisioner', async (t) => {
  const oldAllowlist = process.env.AML_PYTHON_INDEX_ALLOWLIST
  t.after(() => {
    if (oldAllowlist === undefined) delete process.env.AML_PYTHON_INDEX_ALLOWLIST
    else process.env.AML_PYTHON_INDEX_ALLOWLIST = oldAllowlist
  })
  const lookup = t.mock.method(dns, 'lookup', async (host: string) => host === 'bad.example'
    ? [{ address: '192.168.1.1', family: 4 }]
    : [{ address: '1.1.1.1', family: 4 }])
  const mirror = 'https://mirror.example/pypi/simple/'
  const privateMirror = 'https://bad.example/pypi/simple/'
  const unsafe = ['http://mirror.example/simple/', 'https://user:password@mirror.example/simple/', 'https://mirror.example/simple/?token=example', 'https://mirror.example:8443/simple/']
  process.env.AML_PYTHON_INDEX_ALLOWLIST = [mirror, privateMirror, ...unsafe].join(',')

  for (const raw of [...unsafe, 'https://unlisted.example/simple/', 'https://mirror.example/other/']) {
    await assert.rejects(validateAmlIndex(raw), { code: 'AML_PYTHON_INDEX_DENIED' })
  }
  assert.equal(lookup.mock.callCount(), 0)
  await assert.rejects(validateAmlIndex(privateMirror), { code: 'PUBLIC_URL_IP_DENIED' })
  assert.equal(await validateAmlIndex(''), 'https://pypi.org/simple/')
  assert.equal(await validateAmlIndex(mirror), mirror)
})

test('invalid official uv bytes are rejected before staging or extraction', async (t) => {
  if (!['win32', 'darwin', 'linux'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch)) {
    t.skip('uv manifest does not support this platform')
    return
  }
  const sizes: Record<string, number> = {
    'uv-aarch64-apple-darwin.tar.gz': 22496145,
    'uv-aarch64-pc-windows-msvc.zip': 23766948,
    'uv-aarch64-unknown-linux-gnu.tar.gz': 24438519,
    'uv-aarch64-unknown-linux-musl.tar.gz': 24292339,
    'uv-x86_64-apple-darwin.tar.gz': 24120839,
    'uv-x86_64-pc-windows-msvc.zip': 25534683,
    'uv-x86_64-unknown-linux-gnu.tar.gz': 26200011,
    'uv-x86_64-unknown-linux-musl.tar.gz': 26396567,
  }
  t.mock.method(dns, 'lookup', async () => [{ address: '1.1.1.1', family: 4 }])
  const request = t.mock.method(https, 'request', (url: URL, _options: https.RequestOptions, respond: (res: EventEmitter) => void) => {
    assert.equal(url.origin, 'https://github.com')
    assert.match(url.pathname, /^\/astral-sh\/uv\/releases\/download\/0\.11\.29\/uv-/)
    const size = sizes[url.pathname.split('/').pop() ?? '']
    assert.ok(size)
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, headers: { 'content-length': size }, headersDistinct: {}, complete: true, destroy: () => {},
    })
    return Object.assign(new EventEmitter(), {
      end: () => queueMicrotask(() => {
        respond(res)
        setImmediate(() => {
          res.emit('data', Buffer.alloc(size)) // correct length, wrong SHA-256
          res.emit('end')
        })
      }),
    })
  })
  const root = mkdtempSync(join(process.cwd(), '.aml-uv-security-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const rt = runtimeFor(root)
  const result = await installUv(rt)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(result.ok, false)
  assert.match(result.log, /SHA-256/)
  assert.equal(existsSync(rt.toolsDir), false)
  assert.equal(existsSync(rt.runtimeDir), false)
})

test('uv zip and tar.gz archives extract the exact member in memory without system tar', () => {
  const binary = Buffer.from('verified-uv-binary')
  const zip = Buffer.from(zipSync({
    'uv.exe': new Uint8Array(binary),
    'README.txt': new Uint8Array(Buffer.from('ignore')),
  }))
  assert.deepEqual(extractUvMemberFromArchive(zip, { filename: 'uv-x86_64-pc-windows-msvc.zip', member: 'uv.exe' }), binary)
  assert.throws(
    () => extractUvMemberFromArchive(zip, { filename: 'uv-x86_64-pc-windows-msvc.zip', member: 'missing.exe' }),
    { code: 'AML_UV_ARCHIVE_INVALID' },
  )
  const tar = Buffer.concat([
    tarEntry('other/uv', Buffer.from('wrong')),
    tarEntry('uv-x86_64-unknown-linux-gnu/uv', binary),
    Buffer.alloc(1024),
  ])
  const gz = Buffer.from(gzipSync(tar))
  assert.deepEqual(extractUvMemberFromArchive(gz, { filename: 'uv-x86_64-unknown-linux-gnu.tar.gz', member: 'uv-x86_64-unknown-linux-gnu/uv' }), binary)
  assert.throws(
    () => extractUvMemberFromArchive(gz, { filename: 'uv-x86_64-unknown-linux-gnu.tar.gz', member: 'missing/uv' }),
    { code: 'AML_UV_ARCHIVE_INVALID' },
  )
})

test('venv marker binds host/root and detects a moved environment', () => {
  const root = mkdtempSync(join(process.cwd(), '.aml-venv-marker-'))
  try {
    const rt = runtimeFor(root)
    mkdirSync(rt.venvDir, { recursive: true })
    const py = venvPythonPath(rt)
    mkdirSync(join(py, '..'), { recursive: true })
    writeFileSync(py, 'stub')
    writeFileSync(venvMarkerPath(rt), JSON.stringify({
      version: 1, createdAt: new Date().toISOString(), root, platform: process.platform, arch: process.arch, requirementsHash: 'test',
    }))
    assert.equal(venvMarkerMatchesHost(rt), true)
    assert.equal(isVenvReady(rt), true)
    const moved = { ...rt, root: join(root, 'moved-home') }
    assert.equal(venvMarkerMatchesHost(moved), false)
    assert.equal(isVenvReady(moved), false)
    const legacy = { ...rt, root: join(root, 'legacy-home') }
    writeFileSync(venvMarkerPath(rt), new Date().toISOString())
    assert.equal(venvMarkerMatchesHost(legacy), true, 'legacy timestamp markers remain readable')
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runtime platform metadata selects a pinned uv target for Windows/macOS/Linux', () => {
  const info = runtimePlatformInfo()
  assert.equal(info.platform, process.platform)
  assert.equal(info.arch, process.arch)
  if (['win32', 'darwin', 'linux'].includes(process.platform) && ['x64', 'arm64'].includes(process.arch)) {
    assert.ok(info.uvTarget, `expected a uv target for ${info.platform}-${info.arch}`)
  }
  assert.ok(['nsis', 'dmg', 'AppImage', null].includes(info.desktopInstaller))
})
