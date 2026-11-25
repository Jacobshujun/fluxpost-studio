# Canvas 生图请求诊断留存

## Goal

TBD.

## Requirements

- TBD

## Acceptance Criteria

- [ ] TBD

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
# Canvas 生图请求诊断留存

## 目标

批量和画布任务的生图失败需要保留可查证的请求信息。执行日志淘汰后，仍能从任务详情判断是否收到 HTTP 响应，以及失败发生在哪个阶段。

## 验收标准

- 请求前保存本地编号、服务商主机和发送时间，并把编号随请求发送。收到响应头时保存 HTTP 状态及上游返回的请求编号。
- 任务详情展示已有诊断信息，区分响应前故障、响应读取故障、HTTP 错误和无法解析的结果。兼容历史记录。
- 同步和异步提交共用持久化机制。保留已接单任务的查询行为、现有重试策略和手动重试确认。
- 模拟断线、超时、HTTP 错误和无效响应检查通过。诊断记录只保存经过筛选的字段。
