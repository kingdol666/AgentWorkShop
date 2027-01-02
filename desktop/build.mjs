import { spawnSync } from 'node:child_process'
import { constants, existsSync, readdirSync } from 'node:fs'
import { copyFile, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const desktop = dirname(fileURLToPath(import.meta.url))
const shellModules = ['boot.mjs', 'main.mjs', 'sidecar.mjs', 'recovery.mjs', 'update.mjs', 'update-network.mjs', 'install-update.mjs', 'install-wait.mjs', 'update-stage.mjs', 'repair-shortcuts.vbs']
const help = `Usage: npm run build -- --backend <installed agentworkshop directory> [options]

Run on the target OS with Node.js 24 and npm ci in desktop/. Supply a clean npm
pack candidate installed with npm install -g --omit=dev --prefix <empty dir>
<agentworkshop.tgz> for the same OS/arch. The backend path is its
node_modules/agentworkshop folder, not the checkout, a tarball, or a local npm
install with hoisted modules.

  --node-bin <path>      Trusted standalone Node.js 24 executable (default: build Node)
  --node-license <path>  Node.js distribution LICENSE (default: sibling of the binary)
  --vc-runtime-dir <path> Windows x64 only: directory with Microsoft VC++ x64 CRT DLLs
                         (auto-detected from Visual Studio Redist / System32 by default)
  --out <path>           New output directory outside the checkout (default: OS temp)
  --stage-only           Copy and validate resources without producing an installer
  --test-variant <id>   Windows: isolated installer identity for upgrade/uninstall testing
                         (id: [a-z0-9-]{1,12}); still requires the Windows host
  --help                 Show this help
`

/**
 * Windows AV/indexers can briefly lock a freshly written 1.6 GB tree and deny
 * directory renames. Retry briefly, then fall back to a recursive copy so a
 * transient lock cannot fail the whole release build.
 */
async function moveTree(from, to, attempts = 6) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      await rename(from, to)
      return
    }
    catch (err) {
      if (i === attempts - 1) {
        console.warn(`Staged tree rename failed (${err.code ?? err.message}); copying instead`)
        await cp(from, to, { recursive: true })
        await rm(from, { recursive: true, force: true, maxRetries: 5 })
        return
      }
      await new Promise(resolve => setTimeout(resolve, 500 * (i + 1)))
    }
  }
}

function within(parent, child) {
  const rel = relative(parent, child)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

async function requireFile(path) {
  if (!(await lstat(path)).isFile()) throw new Error(`Expected a regular file: ${path}`)
}

// onnxruntime-node and the update extractor import MSVCP140/VCRUNTIME140 on Windows.
// App-local deployment keeps the Windows installer self-contained on a clean
// Windows 10 machine without requiring the VC++ redistributable installer.
const vcRuntimeFiles = ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']
const hostPlatform = process.platform
const hostArch = process.arch
const platformKey = `${hostPlatform}-${hostArch}`

function vcRuntimeCandidateDirs() {
  const dirs = []
  if (process.env.AW_VC_RUNTIME_DIR) dirs.push(resolve(process.env.AW_VC_RUNTIME_DIR))
  const roots = [
    join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio'),
    join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft Visual Studio'),
  ]
  for (const vsRoot of roots) {
    for (const year of ['2022', '2019']) {
      for (const edition of ['BuildTools', 'Community', 'Professional', 'Enterprise']) {
        const redist = join(vsRoot, year, edition, 'VC', 'Redist', 'MSVC')
        if (!existsSync(redist)) continue
        let versions = []
        try {
          versions = readdirSync(redist).sort().reverse()
        }
        catch { /* unreadable */ }
        for (const version of versions) {
          const x64 = join(redist, version, 'x64')
          let crts = []
          try {
            crts = readdirSync(x64).filter(name => name.startsWith('Microsoft.VC'))
          }
          catch { /* skip */ }
          for (const crt of crts) dirs.push(join(x64, crt))
        }
      }
    }
  }
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  dirs.push(join(systemRoot, 'System32'))
  return dirs
}

function findVcRuntimeDir(explicit) {
  const candidates = explicit ? [resolve(explicit)] : vcRuntimeCandidateDirs()
  for (const dir of candidates) {
    if (vcRuntimeFiles.every(name => existsSync(join(dir, name)))) return dir
  }
  throw new Error(`VC++ x64 runtime DLLs not found (${vcRuntimeFiles.join(', ')}). Install the Visual C++ Redistributable or pass --vc-runtime-dir`)
}

async function findOnnxRuntimeBinaryDirs(dir, binaryName, found = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  }
  catch {
    return found
  }
  if (entries.some(entry => entry.isFile() && entry.name.toLowerCase() === binaryName)) found.push(dir)
  for (const entry of entries) {
    if (entry.isDirectory()) await findOnnxRuntimeBinaryDirs(join(dir, entry.name), binaryName, found)
  }
  return found
}

async function stageVcRuntime(stagedBackend, vcRuntimeDir) {
  if (hostPlatform !== 'win32' || hostArch !== 'x64') {
    console.log(`Skipping Windows VC++ runtime staging on ${platformKey}`)
    return
  }
  const packageDir = join(stagedBackend, 'node_modules', 'onnxruntime-node')
  if (!(await lstat(packageDir).catch(() => null))?.isDirectory()) {
    throw new Error('The installed backend is missing optional dependency onnxruntime-node; install with optional dependencies enabled')
  }
  const dllDirs = (await findOnnxRuntimeBinaryDirs(packageDir, 'onnxruntime.dll'))
    .filter(dir => dir.replace(/\\/g, '/').includes('/win32/x64'))
  if (dllDirs.length === 0) throw new Error('The installed onnxruntime-node package has no Windows x64 onnxruntime.dll')
  for (const dir of dllDirs) {
    for (const name of vcRuntimeFiles) {
      await copyFile(join(vcRuntimeDir, name), join(dir, name), constants.COPYFILE_EXCL)
    }
  }
  console.log(`Staged app-local VC++ runtime (${vcRuntimeFiles.length} DLLs) next to ${dllDirs.length} onnxruntime module(s)`)
}

/** Per-platform native SQLite vector extension package names. */
function sqliteVecModule(platform, arch) {
  const os = platform === 'win32' ? 'windows' : platform
  return `sqlite-vec-${os}-${arch}`
}

// Only files from the production npm payload belong at the backend root.
const backendEntries = new Set([
  '.AgentWorkShop', '.env.example', '.output', 'LICENSE', 'README-zh.md', 'README.md',
  'app', 'bin', 'cli', 'config.yml', 'desktop', 'docker-compose.yml', 'docs', 'i18n', 'mcp',
  'node_modules', 'nuxt.config.ts', 'package.json', 'public', 'scripts', 'sdk',
  'server', 'shared', 'skills', 'tsconfig.json', 'tui', 'uno.config.ts',
])
const generatedEntry = /^(?:__pycache__|\.cache|\.nuxt|\.npm|\.pnpm-store|\.runtime|\.turbo|\.venv)$/i
const generatedFile = /\.(?:log|pid|pyc|pyo|sqlite3?(?:-wal|-shm)?)$/i
const privateEntry = /^(?:\.git|\.env(?:\..+)?|\.npmrc|\.netrc|\.pypirc|\.aws|\.ssh|auth\.json|credentials\.json)$|\.(?:key|p12|pfx)$/i

async function copyTree(source, target, backendRoot = source) {
  await mkdir(target)
  const fromRoot = relative(backendRoot, source)
  const desktopShell = fromRoot === 'desktop'
  const electronPackage = fromRoot === join('node_modules', 'electron')
  const files = []
  async function flush() {
    // Wait for the entire batch before aborting so cleanup cannot race a copy.
    const results = await Promise.allSettled(files.splice(0))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
  }
  const entries = (await readdir(source, { withFileTypes: true })).filter((entry) => {
    const from = join(source, entry.name)
    if (entry.isSymbolicLink()) {
      // npm creates .bin/* symlinks on macOS/Linux. They are safe only inside
      // node_modules/.bin and point at local package files; copy the target.
      if (!from.replace(/\\/g, '/').includes('/node_modules/.bin/')) {
        throw new Error(`Refusing to package a symbolic link, junction, or special file: ${from}`)
      }
      return true
    }
    if (!entry.isFile() && !entry.isDirectory()) {
      throw new Error(`Refusing to package a symbolic link, junction, or special file: ${from}`)
    }
    if (entry.name !== '.env.example' && privateEntry.test(entry.name)) {
      throw new Error(`Refusing to package a potentially private file or directory: ${from}`)
    }
    if (generatedEntry.test(entry.name) || (entry.isFile() && generatedFile.test(entry.name))) return false
    // The app has its own Electron distribution; a previous npm launch may have expanded this one.
    if (electronPackage && (entry.name === 'dist' || entry.name === 'path.txt')) return false
    if ((fromRoot === '' && !backendEntries.has(entry.name))
      || (desktopShell && !['package.json', ...shellModules, 'chrome', 'build'].includes(entry.name))) {
      throw new Error(`Unexpected entry in installed backend: ${from}`)
    }
    return true
  })
  for (const entry of entries) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isSymbolicLink()) {
      const real = await realpath(from)
      if (within(backendRoot, real)) await cp(real, to, { dereference: true })
      else throw new Error(`Refusing symlink outside installed backend: ${from}`)
      continue
    }
    if (entry.isDirectory()) {
      if (files.length) await flush()
      await copyTree(from, to, backendRoot)
    }
    else {
      files.push(copyFile(from, to, constants.COPYFILE_EXCL))
      if (files.length === 16) await flush()
    }
  }
  if (files.length) await flush()
}

async function validateNode(exe) {
  if (hostPlatform === 'win32') {
    const handle = await open(exe)
    try {
      const dos = Buffer.alloc(64)
      const pe = Buffer.alloc(6)
      if ((await handle.read(dos, 0, dos.length, 0)).bytesRead !== dos.length
        || dos.readUInt16LE(0) !== 0x5a4d
        || (await handle.read(pe, 0, pe.length, dos.readUInt32LE(0x3c))).bytesRead !== pe.length
        || pe.readUInt32LE(0) !== 0x4550) {
        throw new Error(`Expected a Windows executable: ${exe}`)
      }
    }
    finally {
      await handle.close()
    }
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(NODE_OPTIONS|NODE_PATH|NODE_V8_COVERAGE|ELECTRON_RUN_AS_NODE)$/i.test(key)))
  const probe = spawnSync(exe, ['-p', 'JSON.stringify([process.versions.node,process.platform,process.arch,Boolean(process.versions.electron)])'], {
    cwd: desktop, encoding: 'utf8', env, timeout: 10_000, windowsHide: true,
  })
  if (probe.error || probe.status !== 0) throw new Error(`Could not run the standalone Node executable: ${exe}`, { cause: probe.error })
  const [version, platform, arch, electron] = JSON.parse(probe.stdout)
  if (!/^24\.\d+\.\d+$/.test(version) || platform !== hostPlatform || arch !== hostArch || electron !== false) {
    throw new Error(`Expected standalone Node.js 24 for ${hostPlatform}-${hostArch}; got ${probe.stdout.trim()}`)
  }
  return version
}

async function checkBackend(root) {
  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (metadata.name !== 'agentworkshop' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(metadata.version)) {
    throw new Error('The installed backend must be the agentworkshop npm package with a valid version')
  }
  const vecPkg = sqliteVecModule(hostPlatform, hostArch)
  const vecFile = hostPlatform === 'win32' ? 'vec0.dll' : hostPlatform === 'darwin' ? 'vec0.dylib' : 'vec0.so'
  // Check the sidecar entry points, built UI, and the host SQLite vector extension.
  for (const file of [
    '.output/server/index.mjs', 'scripts/start.mjs', 'scripts/home-bootstrap.mjs',
    'shared/config/home.mjs',
    '.output/.AgentWorkShop/aml-python/requirements.txt', '.output/.AgentWorkShop/optimizer-python/worker.py',
    `node_modules/${vecPkg}/${vecFile}`,
  ]) await requireFile(join(root, file))
  // onnxruntime-node ships the native binding per OS/arch under a N-API tree
  // whose name can change between package versions (napi-v3, napi-v6, ...).
  // Locate the host binding instead of hardcoding one N-API directory.
  const ortRoot = join(root, 'node_modules', 'onnxruntime-node')
  const ortBinding = hostPlatform === 'win32' ? 'onnxruntime.dll' : 'onnxruntime_binding.node'
  const ortDirs = (await findOnnxRuntimeBinaryDirs(ortRoot, ortBinding))
    .filter(dir => dir.replace(/\\/g, '/').toLowerCase().includes(`/${hostPlatform}/${hostArch}`.toLowerCase()))
  if (ortDirs.length === 0) {
    throw new Error(`The installed onnxruntime-node package has no ${hostPlatform}-${hostArch} ${ortBinding}`)
  }
  await requireFile(join(ortDirs[0], ortBinding))
  for (const dir of ['.output/public/_nuxt', '.output/skills', 'node_modules']) {
    if (!(await lstat(join(root, dir))).isDirectory()) throw new Error(`Missing installed backend directory: ${dir}`)
  }
  for (const dependency of Object.keys(metadata.dependencies ?? {})) {
    await requireFile(join(root, 'node_modules', dependency, 'package.json'))
  }
  return metadata.version
}

async function createOutput(requested, checkout, backend) {
  const path = requested && resolve(requested)
  const base = await realpath(path ? dirname(path) : tmpdir())
  const entry = path ? join(base, basename(path)) : base
  if (within(checkout, entry) || within(backend, entry)) {
    throw new Error('Build output must be outside the checkout and the installed backend')
  }
  if (path) {
    await mkdir(entry) // Deliberately refuse to overwrite/reuse any previous output.
    return entry
  }
  return mkdtemp(join(base, 'aw-desktop-'))
}

async function run() {
  const { values: args } = parseArgs({ options: {
    'backend': { type: 'string' }, 'node-bin': { type: 'string' }, 'node-license': { type: 'string' },
    'vc-runtime-dir': { type: 'string' },
    'out': { type: 'string' }, 'stage-only': { type: 'boolean' }, 'test-variant': { type: 'string' }, 'help': { type: 'boolean', short: 'h' },
  } })
  if (args.help) {
    console.log(help)
    return
  }
  if (!args.backend) throw new Error(`--backend is required\n\n${help}`)
  // 测试变体只改安装器身份(appId/产品名/可执行文件名/安装目录/注册表键),后端载荷与正式包逐字节相同:
  // 覆盖升级/卸载演练因此可以在"应用运行中"真实复现,而不会触碰机器上的正式安装与用户数据。
  // 可执行文件名必须独立:electron-builder 的安装器/卸载器按镜像名结束应用进程(taskkill /IM
  // <exe>),与正式包同名会在测试安装时连带杀掉正在运行的正式应用。
  const variant = args['test-variant'] ?? ''
  if (variant && !/^[a-z0-9-]{1,12}$/.test(variant)) throw new Error('--test-variant must match [a-z0-9-]{1,12}')
  const appId = variant ? `com.agentworkshop.desktop.test-${variant}` : 'com.agentworkshop.desktop'
  const productName = variant ? `AgentWorkShop Test ${variant}` : 'AgentWorkShop'
  if (!['win32', 'darwin', 'linux'].includes(hostPlatform) || !['x64', 'arm64'].includes(hostArch) || process.versions.node.split('.')[0] !== '24') {
    throw new Error('Build with Node.js 24 on a supported desktop OS/arch (Windows x64/arm64, macOS x64/arm64, Linux x64/arm64)')
  }
  if (variant && hostPlatform !== 'win32') throw new Error('--test-variant is only supported on Windows')
  const checkout = await realpath(join(desktop, '..'))
  const backendInput = resolve(args.backend)
  if (!(await lstat(backendInput)).isDirectory()) throw new Error('The backend root must not be a symbolic link or junction')
  const backend = await realpath(backendInput)
  if (within(checkout, backend) || basename(backend) !== 'agentworkshop' || basename(dirname(backend)) !== 'node_modules'
    || (await readdir(dirname(backend))).some(name => name !== 'agentworkshop' && !name.startsWith('.') && !name.startsWith('@'))) {
    throw new Error('Use agentworkshop installed alone into an isolated npm global prefix, outside the checkout')
  }
  const nodeSource = resolve(args['node-bin'] ?? process.execPath)
  const expectedNodeExt = hostPlatform === 'win32' ? '.exe' : ''
  if (expectedNodeExt && extname(nodeSource).toLowerCase() !== expectedNodeExt) throw new Error(`--node-bin must point to a trusted standalone Node.js .exe`)
  await requireFile(nodeSource)
  const nodeLicense = resolve(args['node-license'] ?? join(dirname(nodeSource), 'LICENSE'))
  await requireFile(nodeLicense)
  const vcRuntimeDir = hostPlatform === 'win32' && hostArch === 'x64' ? findVcRuntimeDir(args['vc-runtime-dir']) : null
  const nodeBinary = hostPlatform === 'win32' ? 'node.exe' : 'node'

  const out = await createOutput(args.out, checkout, backend)
  const staged = join(out, 'resources')
  const nodeDir = join(staged, 'node')
  const stagedBackend = join(staged, 'backend')
  let keepStage = false
  try {
    await mkdir(staged)
    await mkdir(nodeDir)
    await copyFile(nodeSource, join(nodeDir, nodeBinary), constants.COPYFILE_EXCL)
    if (hostPlatform !== 'win32') await (await import('node:fs/promises')).chmod(join(nodeDir, nodeBinary), 0o755)
    const nodeVersion = await validateNode(join(nodeDir, nodeBinary))
    await copyFile(nodeLicense, join(nodeDir, 'LICENSE'), constants.COPYFILE_EXCL)
    console.log(`Staging backend in ${stagedBackend}`)
    await copyTree(backend, stagedBackend)
    if (vcRuntimeDir) await stageVcRuntime(stagedBackend, vcRuntimeDir)
    const version = await checkBackend(stagedBackend)
    console.log(`Staged AgentWorkShop ${version} with Node.js ${nodeVersion} ${platformKey} in ${staged}`)
    if (args['stage-only']) {
      keepStage = true
      return
    }

    const { Arch, Platform, build } = await import('electron-builder')
    const { devDependencies } = JSON.parse(await readFile(join(desktop, 'package.json'), 'utf8'))
    // Keep compression practical for the full npm tree; an explicit builder override still wins.
    process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= '5'
    const arch = hostArch === 'arm64' ? Arch.arm64 : Arch.x64
    // electron-builder maps x64 to x86_64 for AppImage but leaves arm64 as
    // "arm64"; emit aarch64 explicitly so update.mjs/installerNameFor match.
    const linuxArchName = hostArch === 'arm64' ? 'aarch64' : 'x86_64'
    const targets = hostPlatform === 'win32'
      ? Platform.WINDOWS.createTarget('nsis', arch)
      : hostPlatform === 'darwin'
        ? Platform.MAC.createTarget('dmg', arch)
        : Platform.LINUX.createTarget('AppImage', arch)
    const platformConfig = hostPlatform === 'win32'
      ? {
          win: { executableName: variant ? `AgentWorkShop-Test-${variant}` : 'AgentWorkShop', icon: 'build/icon.ico', signExecutable: false },
          nsis: {
            // Test variants use a different app id and must never touch the release stage.
            ...(!variant && { include: join(desktop, 'stage-only.nsh') }),
            artifactName: `AgentWorkShop-Setup-\${version}-win-\${arch}${variant ? `-test-${variant}` : ''}.\${ext}`,
            installerIcon: 'build/icon.ico',
            uninstallerIcon: 'build/icon.ico',
            oneClick: true,
            perMachine: false,
            createDesktopShortcut: 'always',
            packElevateHelper: false,
            runAfterFinish: false,
            differentialPackage: false,
          },
        }
      : hostPlatform === 'darwin'
        ? {
            mac: {
              category: 'public.app-category.productivity',
              icon: 'build/icon.png',
              target: 'dmg',
              identity: null,
            },
            dmg: { artifactName: `AgentWorkShop-\${version}-mac-\${arch}.\${ext}` },
          }
        : {
            linux: {
              category: 'Development',
              icon: 'build/icon.png',
              target: 'AppImage',
              executableName: 'AgentWorkShop',
            },
            appImage: { artifactName: `AgentWorkShop-\${version}-linux-${linuxArchName}.\${ext}` },
          }
    const artifacts = await build({
      projectDir: desktop,
      targets,
      publish: 'never',
      config: {
        extends: null,
        appId,
        productName,
        electronVersion: devDependencies.electron,
        // One-click NSIS uses the package name for the per-user install folder.
        extraMetadata: { name: variant ? `agentworkshop-test-${variant}` : 'agentworkshop', version },
        directories: { output: out },
        files: [...shellModules, 'chrome/**/*', 'build/*.png'],
        asar: true,
        npmRebuild: false,
        publish: null,
        ...platformConfig,
        // Two complementary placement mechanisms, each verified by an installed-tree
        // audit on 0.26.20 (v0.26.20 defect round):
        //  - `backend` MUST go through the afterPack physical move into appOutDir:
        //    an afterPack-moved tree lands in the unpacked app AND in the full NSIS
        //    payload (1.5GB node_modules verified installed), while extraResources
        //    copying strips `**/node_modules/**` (153MB broken backend).
        //  - `node` MUST be declared as extraResources: an afterPack-moved `node/`
        //    directory did NOT reach the NSIS payload (0.26.20 installed without
        //    resources/node — the sidecar had no runtime and the window never
        //    appeared), while extraResources carried it (89MB verified).
        // Do not unify them onto one mechanism without re-auditing an installed tree.
        extraResources: [
          { from: nodeDir, to: 'node' },
        ],
        async afterPack({ appOutDir }) {
          // electron-builder names the macOS app after productName; Linux/Windows
          // keep the resources/ directory beside the executable.
          const resources = hostPlatform === 'darwin'
            ? join(appOutDir, `${productName}.app`, 'Contents', 'Resources')
            : join(appOutDir, 'resources')
          await moveTree(stagedBackend, join(resources, 'backend'))
        },
      },
    })
    console.log(`Installer: ${artifacts.join(', ')}`)
  }
  finally {
    if (!keepStage) await rm(staged, { recursive: true, force: true, maxRetries: 3 })
  }
}

run().catch((err) => {
  console.error(`Desktop build failed: ${err.message}`)
  process.exitCode = 1
})
