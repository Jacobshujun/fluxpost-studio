# Canvas 批量生图超时与补图

Show queue, submission, retry and uncertain results. Stop automatic ambiguous image resubmissions. Bulk repair missing V2 image results while preserving successes and existing concurrency.

- [x] Durable submission checkpoints prevent replay after an interrupted request.
- [x] Verified connection failures retry in 30 and 60 seconds, then stop. Accepted asynchronous jobs query the original ID.
- [x] Batch repair only queues eligible missing images, confirms ambiguous submissions, and conserves successful outputs.
- [x] Offline coverage verifies the request, restart, UI and batch contracts.
