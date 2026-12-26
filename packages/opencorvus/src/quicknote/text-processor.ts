import { sliceUtf16 } from "@/util/utf8"
/**
 * 文本处理工具模块
 * 提供标题提取和内容长度校验功能
 */

/** 标题最大长度（字符数） */
const TITLE_LENGTH = 15

/** 输入内容最大长度（字符数） */
export const MAX_CONTENT_LENGTH = 2000

/**
 * 从内容中提取标题
 * 自动提取前 15 个字符作为标题
 * @param content - 原始文本内容
 * @returns 提取的标题
 */
export function extractTitle(content: string): string {
  if (!content || content.length === 0) {
    return ""
  }

  // 去除首尾空白后截取前 15 个字符
  const trimmed = content.trim()
  return sliceUtf16(trimmed, 0, TITLE_LENGTH)
}

/**
 * 验证内容长度
 * @param content - 待验证的内容
 * @returns 验证是否通过
 */
export function validateContent(content: string): boolean {
  return content.trim().length > 0 && content.length <= MAX_CONTENT_LENGTH
}
