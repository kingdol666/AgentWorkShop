import { join } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { loadJsonFile, saveJsonFileAtomic } from '../json-store.mjs'
import { normalizeCustomApiInput, type CustomApiInput, type CustomApiNode } from './custom-api.types'

function dbPath(): string {
  return join(ensureDataDir(), 'custom-apis.json')
}

function load(): CustomApiNode[] {
  try {
    const parsed = loadJsonFile(dbPath(), [])
    return Array.isArray(parsed) ? parsed as CustomApiNode[] : []
  }
  catch {
    return []
  }
}

function save(list: CustomApiNode[]): void {
  saveJsonFileAtomic(dbPath(), list)
}

export class CustomApiRepo {
  private list: CustomApiNode[] = load()

  private reloadIfNeeded(): void {
    if (this.list.length === 0) this.list = load()
  }

  all(): CustomApiNode[] {
    this.reloadIfNeeded()
    return this.list
  }

  byId(id: string): CustomApiNode | undefined {
    this.reloadIfNeeded()
    return this.list.find(x => x.id === id)
  }

  byName(name: string): CustomApiNode | undefined {
    this.reloadIfNeeded()
    return this.list.find(x => x.name === name)
  }

  create(input: CustomApiInput): CustomApiNode {
    const node = normalizeCustomApiInput(input)
    this.reloadIfNeeded()
    if (this.list.some(x => x.name === node.name)) {
      throw new AppError(409, ErrorCodes.CONFLICT ?? 'CONFLICT', `自定义 API 名称已存在: ${node.name}`)
    }
    this.list.push(node)
    save(this.list)
    return node
  }

  update(id: string, patch: CustomApiInput): CustomApiNode {
    this.reloadIfNeeded()
    const idx = this.list.findIndex(x => x.id === id)
    if (idx < 0) throw new AppError(404, ErrorCodes.NOT_FOUND, `自定义 API 不存在: ${id}`)
    const next = normalizeCustomApiInput(patch, this.list[idx]!)
    if (this.list.some(x => x.id !== id && x.name === next.name)) {
      throw new AppError(409, ErrorCodes.CONFLICT ?? 'CONFLICT', `自定义 API 名称已存在: ${next.name}`)
    }
    this.list[idx] = next
    save(this.list)
    return next
  }

  remove(id: string): boolean {
    this.reloadIfNeeded()
    const before = this.list.length
    this.list = this.list.filter(x => x.id !== id)
    if (this.list.length !== before) {
      save(this.list)
      return true
    }
    return false
  }
}

const g = globalThis as typeof globalThis & { __customApiRepo?: CustomApiRepo }

export function getCustomApiRepo(): CustomApiRepo {
  g.__customApiRepo ??= new CustomApiRepo()
  return g.__customApiRepo
}

export function resetCustomApiRepoForTests(): void {
  delete (globalThis as typeof g).__customApiRepo
}
