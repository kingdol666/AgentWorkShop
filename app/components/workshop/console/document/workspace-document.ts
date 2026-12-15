import type { WorkspaceDocumentKind, WorkspaceFileSnapshot } from '../session-workspace-types'

export function isBinarySnapshot(snapshot: WorkspaceFileSnapshot | undefined): boolean {
  return snapshot?.encoding === 'base64' && Boolean(snapshot.kind)
}

export function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function encodeBase64Bytes(bytes: Uint8Array): string {
  const chunk = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + chunk)))
  }
  return btoa(binary)
}

export function formatBytes(value: number | undefined): string {
  if (!Number.isFinite(value) || !value || value < 1) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

export function documentKindLabel(kind: WorkspaceDocumentKind): string {
  switch (kind) {
    case 'pdf': return 'PDF'
    case 'docx': return 'Word'
    case 'pptx': return 'PowerPoint'
    case 'xlsx': return 'Excel'
    default: return 'Image'
  }
}

export function workspaceFileIcon(name: string): string {
  const ext = (name.split('.').at(-1) ?? '').toLowerCase()
  if (ext === 'pdf') return 'i-tabler-file-type-pdf'
  if (ext === 'docx' || ext === 'doc') return 'i-tabler-file-type-doc'
  if (ext === 'pptx' || ext === 'ppt') return 'i-tabler-file-type-ppt'
  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'tsv') return 'i-tabler-file-type-xls'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) return 'i-tabler-photo'
  if (ext === 'svg') return 'i-tabler-file-code'
  if (['md', 'markdown', 'txt', 'log'].includes(ext)) return 'i-tabler-file-text'
  if (['zip', 'gz', 'tgz', 'tar', '7z', 'rar'].includes(ext)) return 'i-tabler-file-zip'
  return 'i-tabler-file-code'
}
