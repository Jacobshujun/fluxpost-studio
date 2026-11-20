# Design

- Read both concurrency settings from the process environment on demand. Persist through the Advanced Configuration helper and apply the new limits after successful writes.
- Coalesce Canvas wakeups and bound new workers by ready queue depth and free slots. Track active consumers in a process-wide set. An excess consumer releases its slot at the next claim boundary.
- Resize the shared cloud image pool in place to preserve in-flight requests, FIFO order and cancellation.
- Reuse the numeric field renderer and current API shapes. No database migration is required.
