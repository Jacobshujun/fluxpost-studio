# 验证

2026-11-25，代码验证完成，用户已授权合并当前图片修复并更新3001 LAN候选。

- `node .trellis/verification/canvas_image_recovery_check.mjs` 通过。覆盖提交前持久化编号、请求头关联、HTTP 200 无上游编号时的状态保存、响应体超时、JSON 解析故障、HTTP 错误、诊断字段脱敏、20 条历史上限和取消。
- `node .trellis/verification/image_transport_check.mjs` 通过。允许列出的网络错误码可保留，任意上游错误码不写入诊断。
- 逐图执行、调度、取消运行及取消持久化专项通过。SQLite 验证诊断历史在完成后仍保留，逐图恢复验证成功结果仍保留先前故障记录。
- 完整离线基线通过。ESLint 0 错误、15 条既有警告。TypeScript、生产构建、隔离 HTTP smoke 和 SQLite 检查通过。测试日志位于本地忽略文件 `.tmp-canvas-image-diagnostics-baseline.log`。
- `powershell -ExecutionPolicy Bypass -File .trellis/verification/batch_iteration_browser_checks.ps1` 通过。覆盖三主题、1440/390 宽度的汇总重试、迭代失败、批量创建，以及桌面和手机上的请求编号、故障阶段、错误码展示和补图确认。日志位于 `.tmp-canvas-image-diagnostics-browser.log`。
- 真实服务商是否记录 `X-Client-Request-Id` 待确认。历史缺失字段仍需服务商日志辅助核实。

代码修复采用任务内诊断摘要，活动日志上限为300条。发布前完整基线日志为 `data/lingsuan-edge-async-debug/baseline-before-lan.log`。激活通过主工作区的 `npm run local:lan` 执行，最终身份查看 `/api/version` 及本地忽略的 `.fluxpost-local-candidate.json`。本次发布同时包含兔子参数修复、灵算自定义异步地址支持及参考图核查记录。
