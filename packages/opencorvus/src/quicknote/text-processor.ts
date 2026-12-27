/**
 * 文本处理工具模块
 * 提供标题提取和内容长度校验功能
 */

import { isWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import z from "zod"

/** 标题最大长度（Unicode 码点字符数） */
const TITLE_LENGTH = 15

/** 输入内容最大长度（Unicode 码点字符数） */
export const MAX_CONTENT_LENGTH = 2000

/**
 * 统计字符串中的 Unicode 码点数量
 */
export function codePointLength(content: string): number {
  let count = 0
  for (const _ of content) count += 1
  return count
}

/**
 * 从内容中提取标题
 * 自动提取前 15 个 Unicode 字符作为标题
 * @param content - 原始文本内容
 * @returns 提取的标题
 */
export function extractTitle(content: string): string {
  if (!content || content.length === 0) {
    return ""
  }

  // 去除首尾空白后按 Unicode 码点截取前 15 个字符
  const trimmed = content.trim()
  return Array.from(trimmed).slice(0, TITLE_LENGTH).join("")
}

/**
 * 验证内容长度
 * @param content - 待验证的内容
 * @returns 验证是否通过
 */
export function validateContent(content: string): boolean {
  return QuickNoteContent.safeParse(content).success
}

export const QuickNoteContent = z
  .string()
  .regex(/\S/, {
    message: "Content must contain non-whitespace text",
  })
  .superRefine((content, ctx) => {
    if (content.includes("\0")) {
      ctx.addIssue({
        code: "custom",
        message: "Content must not contain NUL bytes",
      })
    }
    if (!isWellFormedUnicode(content)) {
      ctx.addIssue({
        code: "custom",
        message: "Content must be well-formed Unicode",
      })
    }
    if (codePointLength(content) > MAX_CONTENT_LENGTH) {
      ctx.addIssue({
        code: "custom",
        message: `Content must be at most ${MAX_CONTENT_LENGTH} Unicode code points`,
      })
    }
  })
  .meta({ maxLength: MAX_CONTENT_LENGTH })
