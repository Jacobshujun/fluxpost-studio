# 实施顺序

1. 新增双数据库收藏、摘要 SQL、路由及隔离检查。
2. 实现主题适配、响应式布局、键盘和异步摘要及收藏交互。
3. 接入保存保护、详情加载、URL 历史和工作流写入时的摘要刷新。
4. 运行针对性 SQLite、PostgreSQL、浏览器回归和 `.trellis/verification/check.ps1`。
5. 提交后从干净主工作树执行 `npm run local`，核对 `/api/version` 和新入口。
