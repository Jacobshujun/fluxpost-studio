# GitHub 同步验证（2026-11-27）

- 同步基点为 `599f97c5987eb02b2d55ce91161f059dc13e8cbc`，两个远端分支此前均指向此提交。新增 45 个提交至 `59a8b37902295b175aaf0b64935c392918f38c89`，范围内涉及 271 个最终差异文件，新增 9,330 行、删除 598 行。中文说明另计。
- 审查该范围历史涉及的 341 个不同路径。路径和新增行模式筛查未发现环境文件、运行数据、媒体文件或凭据。唯一疑似签名是 OSS 回归测试使用的模拟值。

```powershell
$env:TRELLIS_SMOKE_PORT = "45678"
powershell -ExecutionPolicy Bypass -File .trellis/verification/check.ps1
```

- 基线退出码为 0，最终输出 `Baseline verification passed.`。Trellis 校验、确定性领域检查、ESLint（0 错误、15 个既有警告）、TypeScript、Next 生产构建、构建配置一致性、45678 隔离 HTTP smoke 和 SQLite 检查均通过。
- 完整日志保存在被忽略的 `.tmp-github-sync-baseline-20261127.log`。服务商联调结果沿用已有证据。
