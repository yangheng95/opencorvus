# QuickNote 模块

快速笔记模块提供六项服务操作。主服务通过 HTTP（Hypertext Transfer Protocol，超文本传输协议）挂载其中五项，项目删除事务调用第六项清理笔记。

## 模块能力

### 1. 文本处理（`text-processor.ts`）

- **`MAX_CONTENT_LENGTH`**：`2000`（输入内容最大字符数）。
- **`extractTitle(content)`**：去除首尾空白后提取前 `15` 个字符作为笔记摘要/标题。
- **`validateContent(content)`**：要求正文为有效 Unicode，包含非空白字符，且最多 `2000` 个 Unicode 码点。

```typescript
import { extractTitle, validateContent, MAX_CONTENT_LENGTH } from "@/quicknote/text-processor"

const valid = validateContent("这是一个测试笔记内容") // true
const title = extractTitle("这是一个很长的测试笔记内容") // "这是一个很长的测试笔记内容" (最多 15 字符)
```

### 2. HTTP 接口（`routes.ts`）

`server/routes/app.ts` 在 `/api/v1` 挂载 `QuickNoteRoutes`。读取、更新和删除均限定在当前项目内。成功响应将结果放在 `{ "code": 200, "data": ... }` 的 `data` 字段中。

| 方法与路径 | 操作标识 | 服务函数 | 成功结果 |
| --- | --- | --- | --- |
| `POST /api/v1/notes` | `quicknote.create` | `createNote` | 新笔记的 `note_id` 和 `summary` |
| `GET /api/v1/notes` | `quicknote.list` | `listNotes` | 按创建时间、标识升序排列的笔记列表（支持可选 `?query=` 大小写无关过滤） |
| `GET /api/v1/notes/:noteID` | `quicknote.get` | `getNote` | 单条笔记详情 |
| `PATCH /api/v1/notes/:noteID` | `quicknote.update` | `updateNote` | 更新正文并重新提取摘要后的笔记详情 |
| `DELETE /api/v1/notes/:noteID` | `quicknote.delete` | `deleteNote` | `note_id` 和 `deleted: true` |

创建和更新共用请求体 `{ "content": "笔记内容" }`。参数校验失败返回 HTTP `400`，指定笔记在当前作用域内找不到时返回 HTTP `404`。

### 3. 服务层与项目清理（`service.ts`）

前五项操作在未指定 `projectID` 时从 `ProjectInstanceContext` 读取项目。缺少项目上下文时仅访问 `project_id` 为空的笔记。`project/delete.ts` 在删除项目的事务中调用 `deleteProjectNotes({ projectID }, db)` 清理该项目的全部笔记。这项批量操作由项目生命周期持有。

## 文件结构

```text
packages/opencorvus/src/quicknote/
├── quicknote.sql.ts   # quick_note 表与索引 Drizzle Schema
├── text-processor.ts  # 标题提取与内容长度校验
├── service.ts         # 五项笔记操作与项目清理
├── routes.ts          # 笔记集合与单条笔记路由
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
