# Implementation

1. Extend the existing gallery and Canvas browser suites and gallery filter checks with default scope, expansion, persistence and delayed-page cases.
2. Implement gallery navigation and preference, then the Canvas node checkbox and query binding.
3. Run the isolated browser suites and full `.trellis/verification/check.ps1` baseline. Record evidence in this task and update the unified library contract.
4. Commit this task, finish the Trellis record, then run `npm run local:lan` and verify `/api/version` and both routes on port `3001`.
