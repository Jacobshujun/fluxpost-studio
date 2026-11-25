# Tuzi 批次样本调试记录

## 验收对象

2026-11-25 使用本地「改色-套图 批量任务 副本 20261125-112208」的冻结预览提取全部10个样本。批次 ID 为 `canvas-schedule-1795576928604-148b8852`，批次版本2，冻结画布版本2789。

执行配置来自3001候选服务使用的配置文件。备用通道为 `https://api.tu-zi.com/v1`，协议为 `tuzi_async`，模型为 `gpt-image-2.6-sunburst`。每个请求生成1张图，尺寸1536×2048，质量high。测试采用串行提交。

## 样本准备

- 复用批量参数绑定、字面输入、Switch、文字拼接、GPT视觉和图片处理执行器。
- 两组各执行一次共享场景理解和一次首图场景理解，共4次视觉调用，结果保存在本地检查点。
- 首图使用改色图、车型图、色卡，顺序对应 `image_1`、`image_2`、`image_3`。非首图使用改色图及该子任务经过图片处理后的车型图。
- 捕获实际发出的multipart文件，保存文件摘要、尺寸、格式和端口对应关系。两张首图各3份参考图，八张非首图各2份参考图。
- 样本准备时遇到环境变量 `NODE_TLS_REJECT_UNAUTHORIZED=0` 与OSS校验冲突。独立调试进程启用证书校验，并在该进程内选择本地媒体保存。处理后的图片沿用现有编码和参考图准备逻辑。

## 实际请求结果

北京时间2026-11-25 11时38分29秒至11时38分51秒，10次 `POST /v1/videos` 全部返回HTTP 400。所有响应均未返回任务ID。

| 样本 | 类型 | 参考图数 | HTTP状态 | 耗时 |
| --- | --- | --- | --- | --- |
| 01-group-1-cover | 第一组首图 | 3 | 400 | 2.725秒 |
| 02-group-1-child-1 | 第一组子图1 | 2 | 400 | 0.509秒 |
| 03-group-1-child-2 | 第一组子图2 | 2 | 400 | 0.521秒 |
| 04-group-1-child-3 | 第一组子图3 | 2 | 400 | 3.530秒 |
| 05-group-1-child-4 | 第一组子图4 | 2 | 400 | 2.745秒 |
| 06-group-2-cover | 第二组首图 | 3 | 400 | 3.094秒 |
| 07-group-2-child-1 | 第二组子图1 | 2 | 400 | 1.624秒 |
| 08-group-2-child-2 | 第二组子图2 | 2 | 400 | 2.291秒 |
| 09-group-2-child-3 | 第二组子图3 | 2 | 400 | 2.173秒 |
| 10-group-2-child-4 | 第二组子图4 | 2 | 400 | 2.014秒 |

统一错误为 `invalid_request`，详细信息为 `json: cannot unmarshal string into Go struct field Alias.n of type uint`。现有适配器把Images API请求的数字计数字段转换为multipart字符串后发送，服务端转换阶段拒绝该字段。

## 修复与验证

Tuzi文档的multipart创建任务结构列出model、prompt、input_reference和size，且每个任务输出1张图。修复使参考图multipart请求省略 `n`。JSON文本生图继续使用数字 `n: 1`。文档取自 https://tuzi-api.apifox.cn/472418522e0.md 。

离线回归先在原实现上复现失败，再在修复后通过。已有 `oss_image_reference_check.mjs` 新增multipart计数字段断言，同时覆盖参考图顺序、JSON计数、任务ID恢复、临时查询错误和结果下载恢复。`image_provider_profiles_check.mjs`、`image_transport_check.mjs` 同样通过。

完整离线基线通过。执行设置 `TRELLIS_SMOKE_PORT=45678` 后运行 `.trellis/verification/check.ps1`，包括现有离线合约、Lint、TypeScript、Next生产构建、构建配置同步、HTTP smoke和SQLite检查。Lint为0错误、15警告。日志为 `data/tuzi-async-debug/baseline-patched.log`。

首轮基线发现本地调试脚本共享产物类型声明不完整，补充明确类型及场景描述类型校验后重新执行完整基线通过。

## 本地证据与继续入口

- 私有调试根目录为 `data/tuzi-async-debug/`，由Git忽略。
- `runner.ts` 为调试脚本，`snapshot.json` 为原始批次快照，`samples.json` 为10个还原后的请求。
- `upstream/` 保存视觉和图片处理检查点，`requests/` 保存提交字段和文件摘要，`references/` 保存实际提交的参考文件，`http/` 保存脱敏响应。
- `results/` 保存逐项结果，`summary.json` 为10项结果汇总。
- 请求后只读核对批次仍为 `ready`、版本2、无启动记录、关联运行数0。快照SHA-256为 `76b07f6217b119a5c631fb9aba8edbe5088bce03128285a16364537230cb80af`。
- 3001身份仍为 `9e0cff826ef1cae109548c340dc3967bd1d0d1ce`。

首轮使用了全部10次提交额度。HTTP 400的计费情况待服务商账单确认。首轮成功图片数为0。

## 用户授权后的首张复测

用户同意先测1张，第一张成功后继续剩余9张，遇到报错先查原因。复测使用同一批冻结样本，独立目录为 `data/tuzi-async-debug/retest-20261125/`。

复测前发现当前候选配置已将Tuzi移动到主通道，协议为 `openai_json`，备用通道已改为LingSuan。调试进程读取当前Tuzi地址和密钥，在进程内显式选择 `tuzi_async`。运行时只读观察原批次为 `running`、版本50，调试继续使用先前保存的版本2冻结样本。

北京时间2026-11-25 11时56分29秒，首图以三份参考图提交。捕获的multipart字段为model、prompt、size、quality、response_format，三份参考文件摘要与首轮一致。

- `POST /v1/videos` 返回HTTP 200，状态 `queued`，任务编号为 `task_dWZHlIuQFuaYYMWVHhI4NVz5iOB1ml5K`。
- 同一任务的第一次 `GET /v1/videos/{id}` 返回HTTP 200，状态 `failed`，错误码 `task_failed`，错误信息为 `upstream_result_unknown: 上游结果未确认，已停止自动重新提交: upstream HTTP 503`。
- 11时57分26秒，第二次GET确认相同终态及上游503，结果地址为空。查询沿用已接收的任务编号。
- 本轮实际新增1次生图提交、2次状态查询、0次视觉调用。剩余9个样本尚未提交。
- 省略计数字段后的真实提交和异步查询已验证，结果下载和图片效果验收仍待成功产物。
- 服务商明确记录任务失败，本地调试按首张成功后继续的约定停止扩展样本。进一步生图需要后续用户指示，费用以服务商记录为准。

本轮完整离线基线通过，日志为 `data/tuzi-async-debug/retest-20261125/baseline.log`。
