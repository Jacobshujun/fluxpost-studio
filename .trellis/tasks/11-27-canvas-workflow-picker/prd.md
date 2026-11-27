# 画布工作流快速查找与个人收藏

## Goal

在画布顶部按名称快速查找、收藏并切换可访问工作流。切换前保存最新修改，失败时保留正在编辑的画布。

## Requirements

- 桌面展开面板，移动端弹层。按名称搜索并组合全部／我的收藏／模板筛选及更新／名称排序。搜索约 250ms 防抖，支持键盘与焦点恢复。
- 摘要分页与个人收藏独立于编辑状态。旧工作流列表兼容批量创作，收藏随工作流删除清理，版本、更新时间与导出契约保持原样。
- 显式深链接按 ID 加载，否则打开最近更新项。切换和前进后退先保存再加载详情。删除当前项后打开最近更新项或显示空画布。

## Acceptance Criteria

- [x] 双数据库隔离验证权限、幂等、级联、匹配、排序和分页。
- [x] 三套主题的桌面和移动端验证键盘、状态、竞态、保存保护和编辑历史。
- [x] 完整离线基线与批量创作回归。
- [ ] 从干净提交激活 3001 候选并检查版本身份与入口。候选收据由启动脚本记录。

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
