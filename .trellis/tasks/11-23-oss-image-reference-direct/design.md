# Design

- Reuse the configured OSS public origin and object prefix to recognize eligible references. Preserve the URL exactly and let the provider validate image bytes and reachability.
- Prepare GPT references per route. JSON-capable edit endpoints use ordered HTTPS and data URLs. ToAPIs preserves OSS URLs and uploads only references that need file preparation. Existing multipart-only providers retain file preparation.
- Apply the same request builder to tracked and ordinary GPT submissions. Resume accepted tasks by ID with no reference preparation.
- Use the existing Qwen image field and Wonder `ImportMedia` URL workflow for direct references.

Protocol evidence includes the 2026-11-23 LingSuan `gpt-image-2` URL edit smoke, the [OpenAI edit API](https://developers.openai.com/api/reference/resources/images/methods/edit), the [Qwen image API](https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference), and the current Wonder URL import and ToAPIs request contracts.
