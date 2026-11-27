# 验证记录

2026-11-27

- `canvas_workflow_picker_check.mjs` 的 SQLite 内存库与 PostgreSQL 独立临时 schema 均通过。覆盖账号隔离、管理员收藏、幂等、级联、工作流行保持相同、名称检索、模板筛选、分页、接口参数和旧列表契约。
- `canvas_workflow_picker_browser_check.py` 在 1440 与 390 宽度下通过 professional、editorial、creator 六组场景。独立导航场景覆盖显式深链接、连续保存、普通保存错误、版本冲突、详情读取失败、快速前进后退、删除、图状态和撤销历史。
- 画布保存竞态、指针交互、分组、视频加载、字幕显示和编辑、批量创作浏览器回归通过。浏览器使用隔离的 API 与媒体样本。
- `powershell -ExecutionPolicy Bypass -File .trellis/verification/check.ps1` 通过完整离线基线，包括 lint、类型检查、构建和 HTTP smoke。Lint 为 0 错误、15 条既有警告。
- 候选版本以监听端口 `3001` 的 `/api/version` 和启动脚本收据核验。账号收藏写入使用隔离验证数据。
