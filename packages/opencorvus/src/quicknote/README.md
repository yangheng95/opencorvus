# QuickNote 模块

快速笔记模块，提供纯文本标题提取与长度校验、笔记创建及按项目删除清理，以及当前已挂载的 HTTP（Hypertext Transfer Protocol，超文本传输协议）创建接口。

## 模块能力

### 1. 文本处理（`text-processor.ts`）

- **`MAX_CONTENT_LENGTH`**：`2000`（输入内容最大字符数）。
- **`extractTitle(content)`**：去除首尾空白后提取前 `15` 个字符作为笔记摘要/标题。
- **`validateContent(content)`**：校验输入内容长度不超过 `2000` 个字符。

```typescript
import { extractTitle, validateContent, MAX_CONTENT_LENGTH } from "@/quicknote/text-processor"

const valid = validateContent("这是一个测试笔记内容") // true
const title = extractTitle("这是一个很长的测试笔记内容") // "这是一个很长的测试笔记内容" (最多 15 字符)
```

### 2. HTTP 接口（`routes.ts`）

由主服务在 `/api/v1` 前缀下挂载，当前仅提供创建接口：

```http
POST /api/v1/notes
Content-Type: application/json

{
  "content": "笔记内容"
}
```

成功响应（HTTP `200`）：

```json
{
  "code": 200,
  "data": {
    "note_id": "nte_abc123...",
    "summary": "笔记内容"
  }
}
```

请求体校验失败时遵循通用错误契约返回 HTTP `400`。当前未挂载查询、列表或单条删除 HTTP 路由。

### 3. 服务层接口（`service.ts`）

当前服务层仅导出创建笔记与按项目清理两项操作：

```typescript
import { createNote, deleteProjectNotes } from "@/quicknote/service"

// 创建笔记（projectID 缺省时读取当前 ProjectInstanceContext）
const created = createNote({
  content: "笔记内容",
})
// created: { note_id: "nte_...", summary: "笔记内容" }

// 删除项目时清理关联笔记（支持复用外层事务 db）
deleteProjectNotes({ projectID: "prj_..." })
```

## 文件结构

```text
packages/opencorvus/src/quicknote/
├── quicknote.sql.ts   # quick_note 表与索引 Drizzle Schema
├── text-processor.ts  # 标题提取与内容长度校验
├── service.ts         # createNote 与 deleteProjectNotes
├── routes.ts          # POST /api/v1/notes Hono OpenAPI 路由
└── README.md          # 本说明文档
```

## 数据库 Schema（`quick_note`）

`quick_note` 表的唯一真源为 `packages/opencorvus/src/quicknote/quicknote.sql.ts`，关键列包括：

- `id`（主键，格式 `nte_...`）
- `project_id`（可空项目标识，含索引 `quick_note_project_idx`）
- `content`（非空正文，应用层限制 `<= 2000` 字符）
- `summary`（非空摘要，当前由 `extractTitle` 写入前 15 字符）
- `tags`（JSON 字符串，当前默认 `"[]"`）
- `status`（状态字符串，当前默认 `"draft"`，含索引 `quick_note_status_idx`）
- `user_id`（可空用户标识，含索引 `quick_note_user_idx`）
- `time_created` / `time_updated`（非空整数时间戳）

## 相关测试

```bash
bun test packages/opencorvus/test/round9-mcp-pty-status-quicknote.test.ts
```
