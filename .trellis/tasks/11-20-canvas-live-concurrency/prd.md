# Live Canvas concurrency in advanced settings

## Goal

Let an administrator tune the shared Canvas run queue from Advanced Configuration while work is in flight.

## Requirements

- Add `无限画布任务并发` and `云端生图并发` to `运行时与队列`. Reuse the existing admin API and environment persistence for both settings.
- Accept positive safe integers, including 200 and 300. Clearing restores 32 for Canvas and 100 for cloud image concurrency. Display both effective limits.
- Increase capacity immediately for queued runs. When reducing capacity, let claimed runs finish and prevent excess workers from claiming more.
- Manual Canvas runs and batch children share this setting. Provider pacing and media pools retain their existing contracts.

## Acceptance Criteria

- [x] Admin save wakes queued work when the limits rise. Tests cover 300 active workers or image requests, in-place reduction, and Canvas admission bounded by ready work.
- [x] Range errors, authorization failures and persistence errors leave the setting unchanged. Clear and restart restore the intended limit.
- [x] Isolated runtime and Trellis baseline checks pass for both settings.
- [ ] Compare live throughput after local activation.
