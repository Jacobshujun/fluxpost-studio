# Design

- Add an explicit `lingsuan_async` profile to existing config and provider contracts. Keep all existing profile defaults. Use the tested HTTPS provider origin.
- Use JSON `POST /v1/images/generations/async`, with ordered `images[].image_url` data URLs for prepared references. Confirm public OSS URL support for this async endpoint before enabling direct forwarding.
- Reuse the existing provider receipt callback and durable Canvas queue. Save the returned ID and route before yielding; resume using only `GET /v1/images/tasks/{id}` on that provider. Reject incompatible route/profile changes rather than starting a new generation.
- Reuse the existing uncertain-submission tracking, shared image pool, and runtime-media pipeline. Keep accepted receipts on temporary status errors; surface explicit failures and expiration without failover or resubmission.
- Activation is separate. Drain accepted tasks before changing protocol or credentials. Keep synchronous and ToAPIs flows unchanged.
