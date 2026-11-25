# LingSuan async 自定义地址修复

## 实现

2026-11-25 根据用户要求移除 `lingsuan_async` 的固定域名限制。协议选择决定请求结构，主通道和备用通道使用各自配置的HTTPS基础地址及路径前缀。地址校验只保留HTTPS、无内嵌账号密码、无查询参数和片段的要求。

`supportsDirectOssReferences` 按 `lingsuan_async` 协议声明能力，支持自定义地址。实际使用直传仍由现有开关控制。

## 回归验证

扩展已有 `oss_image_reference_check.mjs`，覆盖Edge备用通道多参考图提交、回执中的备用通道归属、新实例按原ID查询、主通道自定义域名和路径前缀、可选OSS直传及无效基础地址拒绝。新增测试先在原限制上失败，修复后通过。

`lingsuan_async_check.mjs`、`image_provider_profiles_check.mjs` 和 `image_transport_check.mjs` 通过。

## 真实已完成任务恢复

独立进程读取当前候选服务配置，使用备用地址 `https://edge.lingsuan.org/v1` 及 `lingsuan_async`。调用正常的 `generateCanvasGptImages`，恢复任务 `imgtask_fee46cbb25fa4816b887b9cd103a2933`。

任务状态查询及原图下载均返回HTTP 200，生成器返回 `completed` 及本地PNG路径。下载文件为4,266,924字节，SHA-256与之前的测试图片一致。验证期间仅允许GET，实际记录为一次Edge任务查询及一次图片下载，共0次新增生图提交。本次使用本地媒体保存，凭据只在进程内读取。

私有证据为 `data/lingsuan-edge-async-debug/application-resume.json`，验证脚本为同目录 `app-resume.ts`。

## 完整基线与运行版本

完整离线基线通过，包括Lint、TypeScript、Next生产构建、构建配置同步、HTTP smoke和SQLite检查。日志为 `data/lingsuan-edge-async-debug/baseline-custom-url.log`。

用户已明确授权提交并更新LAN。发布前重新运行完整离线基线，日志为 `data/lingsuan-edge-async-debug/baseline-before-lan.log`。使用 `npm run local:lan` 从主工作区的干净提交构建和激活3001候选。最终激活身份由 `/api/version` 及忽略的 `.fluxpost-local-candidate.json` 确认，启动与LAN检查日志保存在 `data/lingsuan-edge-async-debug/`。
