/**
 * 资料空间二进制存储：data/spaces/<workspace>/<space>/<document>/<version>.<ext>
 * 目录 0700、文件 0600；路径由 UUID 段 + 白名单扩展名组成，读写前做 realpath 边界校验。
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { AppError } from '../../../utils/errors'

export const SPACE_MAX_FILE_BYTES = 25 * 1024 * 1024
export const SPACE_MAX_DOCUMENTS = 200
export const SPACE_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024

function spacesRoot(dataDir?: string): string {
  const base = dataDir ?? ensureDataDir()
  const root = join(base, 'spaces')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  return root
}

function assertUnderRoot(root: string, path: string): void {
  const realRoot = realpathSync.native(root)
  const realPath = existsSync(path) ? realpathSync.native(path) : path
  if (!realPath.startsWith(`${realRoot}\\`) && !realPath.startsWith(`${realRoot}/`) && realPath !== realRoot) {
    throw new AppError(400, 'INVALID_PATH', '资料路径越界')
  }
}

export interface StoredBlob { path: string, sha256: string, sizeBytes: number }

export function storeSpaceBlob(input: {
  workspaceId: string
  spaceId: string
  documentId: string
  version: number
  ext: string
  bytes: Uint8Array
  dataDir?: string
}): StoredBlob {
  const root = spacesRoot(input.dataDir)
  const dir = join(root, input.workspaceId, input.spaceId, input.documentId)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const safeExt = /^[a-z0-9]{1,10}$/.test(input.ext) ? input.ext : 'bin'
  const path = join(dir, `${input.version}.${safeExt}`)
  assertUnderRoot(root, dir)
  writeFileSync(path, input.bytes, { mode: 0o600 })
  if (lstatSync(path).size !== input.bytes.byteLength) {
    throw new AppError(500, 'BLOB_WRITE_FAILED', '资料写入不完整')
  }
  const sha256 = createHash('sha256').update(input.bytes).digest('hex')
  return { path, sha256, sizeBytes: input.bytes.byteLength }
}

export function readSpaceBlob(path: string, dataDir?: string): Uint8Array {
  const root = spacesRoot(dataDir)
  assertUnderRoot(root, path)
  if (!existsSync(path)) throw new AppError(404, 'BLOB_MISSING', '资料文件已不存在')
  // 必须是普通 Uint8Array：pdf.js 明确拒绝 Buffer（"Please provide binary data as
  // Uint8Array, rather than Buffer"），实测会让所有 PDF 解析失败。
  return Uint8Array.from(readFileSync(path))
}

export function removeSpaceBlob(path: string, dataDir?: string): void {
  try {
    const root = spacesRoot(dataDir)
    assertUnderRoot(root, path)
    rmSync(path, { force: true })
  }
  catch { /* GC 失败留待下轮；检索已按 deleted_at 排除 */ }
}

export function newDocumentId(): string {
  return randomUUID()
}

export function newVersionId(): string {
  return randomUUID()
}
