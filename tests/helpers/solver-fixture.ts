import assert from 'node:assert/strict'
import { mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 真实求解测试只借用解释器。各测试文件独立进程，不能并发供给或重建桌面端的 .venv。
const configured = process.env.AW_TEST_SOLVER_PYTHON
const aml = resolve(process.env.AW_AML_DIR || join(homedir(), '.AgentWorkShop', 'aml'))
export const venvPython = configured ?? join(aml, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']))
const available = statSync(venvPython, { throwIfNoEntry: false })?.isFile()
if (configured !== undefined)
  assert.ok(isAbsolute(configured) && available, 'AW_TEST_SOLVER_PYTHON 必须指向已准备好的 Python 解释器绝对路径')
export const skip = !available && 'AML venv 不存在'

export async function solverFixture() {
  const home = mkdtempSync(join(tmpdir(), 'aw-solver-'))
  process.env.AGENTWORKSHOP_TEST = '1'
  process.env.AW_MODE = 'home'
  process.env.AW_HOME = home
  process.env.AW_AML_DIR = join(home, 'aml')
  process.env.AW_OPTIMIZER_PYHOME ??= fileURLToPath(new URL('../../server/services/workshop/optimization/python/', import.meta.url))
  process.env.NO_PROXY = '127.0.0.1,localhost'

  const { openWorkshopDb } = await import('../../server/services/workshop/db/database/open')
  const { configureAmlRuntime } = await import('../../server/services/workshop/aml/runtime')
  const { venvMarkerPath } = await import('../../server/services/workshop/aml/python-runtime')
  const { SolverWorkerPool, optimizerPythonDir } = await import('../../server/services/workshop/optimization/worker-client')
  if (available) {
    const rt = configureAmlRuntime(openWorkshopDb(join(home, 'solver.sqlite')))
    assert.equal(rt.root, process.env.AW_AML_DIR)
    // probe 用标记时间区分缓存代次。标记与运行时目录只写入本进程的临时根。
    writeFileSync(venvMarkerPath(rt), venvPython, { flag: 'wx' })
  }

  class ReadOnlySolverPool extends SolverWorkerPool {
    override async ensureReady() {
      return venvPython
    }
  }
  return { SolverWorkerPool: ReadOnlySolverPool, optimizerPythonDir }
}
