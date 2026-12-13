/** 资料解析的统一中间形态：结构优先（标题路径 + 页码），分块器只消费它。 */
export interface ParsedSection {
  /** 标题路径（从一级到当前），无结构时为空数组 */
  headingPath: string[]
  pageFrom: number | null
  pageTo: number | null
  text: string
}

export interface ParsedDocument {
  sections: ParsedSection[]
  pageCount: number
  /** 解析器标识（写入 space_document_versions.parser） */
  parser: string
  /** 解析器版本（升级后可重解析而不重复行） */
  parserVersion: string
}

/** 可分类的解析失败（pipeline 把它映射到文档 error_code）。 */
export type ParseErrorCode = 'UNSUPPORTED_TYPE' | 'ENCRYPTED_PDF' | 'NO_TEXT_LAYER' | 'EMPTY_DOCUMENT' | 'PARSE_FAILED' | 'TIMEOUT'

export class ParseError extends Error {
  readonly code: ParseErrorCode
  constructor(code: ParseErrorCode, message: string) {
    super(message)
    this.name = 'ParseError'
    this.code = code
  }
}

export const PARSER_VERSION = '1'
