import { readFileSync } from "node:fs";
import path from "node:path";

const projectRoot = process.cwd();

function read(relativePath) {
  return readFileSync(path.join(projectRoot, relativePath), "utf8");
}

function assertContains(source, pattern, message) {
  if (!pattern.test(source)) throw new Error(message);
}

function assertNotContains(source, pattern, message) {
  if (pattern.test(source)) throw new Error(message);
}

const imageGeneration = read("src/lib/image-generation.ts");
const creationControls = read("src/lib/creation-controls.ts");
const imageSizeOptions = read("src/lib/image-size-options.ts");
const page = read("src/app/page.tsx");
const workspaceSettings = read("src/lib/workspace-settings.ts");
const config = read("src/lib/config.ts");
const imagesRoute = read("src/app/api/images/route.ts");

assertContains(
  config,
  /openaiImageRequestTimeoutMs:\s*numberOrDefault\(process\.env\.OPENAI_IMAGE_REQUEST_TIMEOUT_MS,\s*180_000\)/,
  "Generic image request timeout must be configurable through OPENAI_IMAGE_REQUEST_TIMEOUT_MS.",
);

assertContains(
  config,
  /openaiImageApiKey:\s*process\.env\.OPENAI_IMAGE_API_KEY\s*\|\|\s*process\.env\.OPENAI_API_KEY\s*\|\|\s*""/,
  "Image API key must be configurable through OPENAI_IMAGE_API_KEY with OPENAI_API_KEY fallback.",
);

assertContains(
  config,
  /openaiImageBackupBaseUrl:\s*normalizeOptionalBaseUrl\(process\.env\.OPENAI_IMAGE_BACKUP_BASE_URL\s*\|\|\s*""\)/,
  "Backup image API base URL must be configurable through OPENAI_IMAGE_BACKUP_BASE_URL.",
);

assertContains(
  config,
  /openaiImageBackupApiKey:\s*process\.env\.OPENAI_IMAGE_BACKUP_API_KEY\s*\|\|\s*""/,
  "Backup image API key must be configurable through OPENAI_IMAGE_BACKUP_API_KEY.",
);

assertContains(
  config,
  /openaiImageEndpoint:\s*normalizeImageEndpoint\(process\.env\.OPENAI_IMAGE_ENDPOINT\s*\|\|\s*"images"\)/,
  "Image endpoint should default to Images API so reference-image tasks send source images through /images/edits.",
);

assertContains(
  imageGeneration,
  /const imageRequestTimeoutMs = appConfig\.openaiImageRequestTimeoutMs;/,
  "Image generation should use the configured OpenAI-compatible image request timeout.",
);

assertContains(
  imageSizeOptions,
  /export const imageGenerationSizeOptions[\s\S]*auto[\s\S]*1024x1024[\s\S]*1024x1536[\s\S]*1536x1024[\s\S]*2048x2048[\s\S]*2048x1152[\s\S]*1152x2048[\s\S]*3840x2160[\s\S]*2160x3840/,
  "GPT image generation sizes must be exposed as actual request-size options.",
);

assertContains(
  workspaceSettings,
  /imageSize:\s*defaultImageGenerationSize/,
  "Workspace image-size defaults should use the shared GPT image size option.",
);

assertContains(
  page,
  /toApisImageRatios\.map[\s\S]*toApisImageResolutions\.map/,
  "The frontend should render image dimensions from the same supported choices as Canvas GPT nodes.",
);

assertContains(
  page,
  /function ImageDimensionSelects[\s\S]*<select[\s\S]*aria-label="图片比例"[\s\S]*<select[\s\S]*aria-label="图片分辨率"/,
  "Simple image dimensions must use ratio and resolution selects instead of manual pixel input.",
);

assertContains(
  imageSizeOptions,
  /function normalizeValidImageGenerationSize[\s\S]*\^\\d\{2,5\}x\\d\{2,5\}\$[\s\S]*width < 64[\s\S]*width > 8192[\s\S]*return `\$\{width\}x\$\{height\}`/,
  "Backend image size normalization should accept validated manual widthxheight values without folding them to presets.",
);

assertContains(
  imageGeneration,
  /size:\s*normalizeImageGenerationSize\(options\?\.size\)/,
  "Backend image generation should normalize request size through the shared GPT image size options.",
);

assertContains(
  imagesRoute,
  /const imageSize = normalizeImageGenerationSize\(body\.size\)[\s\S]*size:\s*imageSize/,
  "The manual images API should normalize the requested GPT image size before dispatch.",
);

assertNotContains(
  imagesRoute,
  /1200x1600/,
  "Image API routes should not keep the old 1200x1600 fallback size.",
);

assertNotContains(
  imageGeneration,
  /const allowed = \["auto", "1024x1024", "1024x1536", "1536x1024", "2048x2048", "2048x1152", "1152x2048", "3840x2160", "2160x3840"\]/,
  "Backend image size options should not maintain a separate hard-coded allowed list.",
);

assertContains(
  imageGeneration,
  /openaiImageUrl\(endpointPath,\s*route\)[\s\S]*buildStandardImagesApiRequest\(route,/,
  "Images provider requests should use the active primary/backup image API route.",
);

assertContains(
  imageGeneration,
  /references\.files\.length \|\| references\.entries\.some\(\(entry\) => entry\.directUrl\) \? "images\/edits" : "images\/generations"/,
  "Reference-image tasks should use images/edits while text-to-image uses images/generations.",
);

assertContains(
  imageGeneration,
  /const taskPrompt = buildSingleImageTaskPrompt\(prompt, task\)[\s\S]*callImagesApi\(taskPrompt, 1, imageOptions, getTaskReferenceImages\(task\), task\)/,
  "Selected image tasks, including viral replication slots, must send their per-task prompt and task reference images through Images API edits.",
);

assertContains(
  imageGeneration,
  /export type ImageTaskGenerationResult[\s\S]*status:\s*"completed"\s*\|\s*"needs_review"\s*\|\s*"failed"\s*\|\s*"skipped"[\s\S]*fallbackUsed:\s*boolean/,
  "Image generation should return per-task diagnostics so viral drafts can show review reasons.",
);

assertContains(
  imageGeneration,
  /function isStrictDualReferenceTask\(task: SourceImageTask\)[\s\S]*task\.referencePolicy === "strict_dual_reference"/,
  "Strict viral image tasks must be distinguishable from ordinary best-effort image tasks.",
);

assertContains(
  imageGeneration,
  /Strict viral image imitation requires OPENAI_IMAGE_ENDPOINT=images[\s\S]*\/images\/edits/,
  "Strict viral image tasks must refuse non-Images endpoints instead of dropping reference images.",
);

assertContains(
  imageGeneration,
  /referenceImages\.length !== 2 \|\| usableCount !== 2[\s\S]*Strict viral image imitation requires exactly 2 prepared reference images/,
  "Strict viral image tasks must require exactly two prepared reference files before calling /images/edits.",
);

assertContains(
  imageGeneration,
  /if \(isStrictDualReferenceTask\(task\)\) \{[\s\S]*recordStrictTaskNeedsReview\(task, message, "Strict viral image task needs review"\)/,
  "Strict viral image tasks must save provider/fallback failures as needs_review instead of using source-image fallback.",
);

assertContains(
  imageGeneration,
  /function getTaskReferenceImages\(task: SourceImageTask\)[\s\S]*task\.url[\s\S]*task\.referenceUrls/,
  "Selected image tasks should include the primary reference and any ordered additional reference URLs.",
);

assertContains(
  creationControls,
  /task\.referencePolicy === "strict_dual_reference"[\s\S]*Reference image 1[\s\S]*Reference image 2/,
  "Strict viral image task prompts must preserve the two-reference contract instead of reusing single-reference task wording.",
);

assertNotContains(
  config,
  /VIRAL_IMAGE_REFERENCE_CONSTRAINT_PROMPT|viralImageReferenceConstraintPrompt/,
  "Strict viral reference wording must not use a separate environment variable; users control it through VIRAL_IMAGE_IMITATION_PROMPT.",
);

assertNotContains(
  creationControls,
  /Reference image 1 has the highest priority for vehicle angle, perspective, scale, placement, exterior geometry, and visible details/,
  "Strict viral image task prompts must not hard-code reference image 1 constraints.",
);

assertNotContains(
  creationControls,
  /Use reference image 2 (?:as|only as) .*reference/,
  "Strict viral image task prompts must not hard-code reference image 2 constraints.",
);

assertContains(
  imageGeneration,
  /new FormData\(\)[\s\S]*form\.append\("image\[\]"[\s\S]*openaiImageHeaders\(false,\s*route,\s*true\)/,
  "Image edits should use multipart/form-data with binary image upload and the active route key.",
);

assertContains(
  imageGeneration,
  /function buildStandardImagesGenerationBody[\s\S]*n:\s*count[\s\S]*output_format:\s*options\.outputFormat \|\| "png"[\s\S]*response_format:\s*"b64_json"/,
  "Text-to-image requests should pass the requested count and output format in one standard Images API body.",
);

assertContains(
  imageGeneration,
  /function buildStandardImagesGenerationBody[\s\S]*response_format:\s*"b64_json"[\s\S]*stream:\s*true/,
  "Text-to-image requests should enable standard OpenAI SSE streaming.",
);

assertContains(
  imageGeneration,
  /form\.append\("stream",\s*"true"\)/,
  "Image edits should enable standard OpenAI SSE streaming in multipart form data.",
);

assertContains(
  imageGeneration,
  /openaiImageHeaders\((?:true|false),\s*route,\s*true\)/,
  "Standard Images API requests should advertise text/event-stream.",
);

assertContains(
  imageGeneration,
  /fetchOpenAiImageSse\([\s\S]*getRemainingTimeoutMs\(deadline\)/,
  "Standard Images API requests should keep the deadline active while consuming SSE.",
);

assertContains(
  imageGeneration,
  /if \(asyncTask\?\.resumeTaskId\) return makeResumedTaskReferences\(referenceImages\);[\s\S]*await prepareReferenceImages\(referenceImages,\s*options\.size,\s*options\.strictReferencePreparation === true,\s*direct\)/,
  "New image edits should prepare references at the requested size, while accepted tasks resume without preparing or uploading references again.",
);

assertContains(
  imageGeneration,
  /form\.append\("size", options\.size\)/,
  "Image edits should send the user-requested size parameter to gpt-image-2.",
);

assertContains(
  imageGeneration,
  /const sizeConstrainedPrompt = buildImageSizeConstrainedPrompt\(prompt,\s*options\.size\)/,
  "Image requests should add an explicit prompt-side size constraint before calling gpt-image-2.",
);

assertContains(
  imageGeneration,
  /function normalizeReferenceImageFile\(filePath: string,\s*requestedSize: ImageGenerationOptions\["size"\]\)[\s\S]*parseRequestedPixelSize\(requestedSize\)[\s\S]*runImageResize\(filePath,\s*outputFile,\s*target\)/,
  "Reference images should be normalized to the requested edit canvas before upload.",
);

assertContains(
  imageGeneration,
  /force_original_aspect_ratio=decrease,pad=\$\{target\.width\}:\$\{target\.height\}/,
  "Reference image preparation should pad input material to the requested GPT image size before images/edits upload.",
);

assertContains(
  imageGeneration,
  /Generated image saved from provider output without local resizing/,
  "Generated image save logs should state that provider outputs are saved directly.",
);

assertContains(
  imageGeneration,
  /const imageUrls = \[\.\.\.\(await saveBase64Images\(base64Images, options\)\), \.\.\.\(await materializeGeneratedImageUrls\(remoteUrls, options\)\)\]\.slice\(0, count\)/,
  "Images API URL outputs must be downloaded into local generated files before being persisted on posts.",
);

assertContains(
  imageGeneration,
  /async function materializeGeneratedImageUrls\(remoteUrls: string\[\], options: ImageGenerationOptions\)/,
  "Image generation must have a local materialization path for provider-returned remote URLs.",
);

assertContains(
  imageGeneration,
  /imageUrls\.push\(await downloadGeneratedImageUrl\(remoteUrl,\s*index, options\)\)/,
  "Image generation must download each provider-returned remote URL before returning it.",
);

assertNotContains(
  imageGeneration,
  /saveBase64Images\(base64Images,\s*options\.size\)|normalizeGeneratedImageOutput|runGeneratedImageResize|Generated image normalized|Generated image saved and normalized|,\s*\.\.\.remoteUrls\]\.slice\(0, count\)/,
  "Provider-returned images must not be resized locally after gpt-image-2 returns.",
);

assertContains(
  imageGeneration,
  /data = await requestSingleStandardImagesApiWithRetry\(initialRoute,\s*prompt,\s*count,\s*startedAt/,
  "Multiple requested images should be generated through one request carrying n.",
);
assertNotContains(
  imageGeneration,
  /for \(let index = 0; index < Math\.max\(1,\s*Math\.floor\(count\)\); index \+= 1\)/,
  "Image count must not fan out into repeated paid requests.",
);

assertContains(
  imageGeneration,
  /function isImageProviderConfigured\(\) \{[\s\S]*isStandardImagesApiRouteConfigured\("primary"\)[\s\S]*isStandardImagesApiRouteConfigured\("backup"\)/,
  "Images provider configuration should accept a configured primary or backup image API route.",
);

assertContains(
  imageGeneration,
  /let activeStandardImagesApiRoute:\s*OpenaiImageApiRoute\s*=\s*"primary"/,
  "Images API failover should keep an in-process active primary/backup route.",
);

assertContains(
  imageGeneration,
  /resolveNextStandardImagesApiRoute[\s\S]*currentRoute === "primary" \? "backup" : "primary"/,
  "Images API failover should switch from primary to backup and from backup to primary.",
);

assertContains(
  imageGeneration,
  /restorePrimaryStandardImagesApiRouteAfterBackupFailure[\s\S]*route === "backup"[\s\S]*activeStandardImagesApiRoute = "primary"/,
  "Backup image API failure should restore the active route to primary.",
);

assertContains(
  config,
  /isOpenaiImageRouteConfigured\(route: OpenaiImageApiRoute\)[\s\S]*route === "backup"[\s\S]*openaiImageBackupBaseUrl[\s\S]*openaiImageBackupApiKey/,
  "Backup image API route should require both backup base URL and backup API key.",
);

assertContains(
  imageGeneration,
  /function openaiImageHeaders\(json = true,\s*route: OpenaiImageApiRoute = "primary",\s*stream = false\)[\s\S]*openaiImageApiKey\(route\)/,
  "Image request headers should use the active route API key.",
);

assertNotContains(
  imageGeneration,
  /callRunningHubImageApi|runningHubUrl|RUNNINGHUB_|appConfig\.runningHub/,
  "Image generation must not contain RunningHub request paths or credentials.",
);

assertNotContains(
  config,
  /RUNNINGHUB_|runningHub/,
  "Runtime config must not expose or depend on RunningHub image settings.",
);

assertContains(
  imageGeneration,
  /function isImageTaskSourceFallbackError\(error: unknown\)[\s\S]*isImageTaskTimeoutError\(error\)/,
  "Selected source-image tasks should share one fallback predicate that includes timeout errors.",
);

assertContains(
  imageGeneration,
  /function isImageTaskSourceFallbackError\(error: unknown\)[\s\S]*Gateway Time-\?out/,
  "Selected source-image tasks should treat gateway timeouts as source-image fallback cases.",
);

assertContains(
  imageGeneration,
  /function isImageTaskSourceFallbackError\(error: unknown\)[\s\S]*50\[0234\]/,
  "Selected source-image tasks should treat transient 5xx provider failures as source-image fallback cases.",
);

assertContains(
  imageGeneration,
  /if \(imageOptions\.allowSourceFallback !== false && isImageTaskSourceFallbackError\(error\)\) \{[\s\S]*const fallback = await resolveSourceFallback\(task, message\)[\s\S]*Image task failed; using source image[\s\S]*fallbackUrl: task\.url[\s\S]*outputUrl: fallbackUrl[\s\S]*imageUrls: \[fallbackUrl\]/,
  "Recoverable selected image task failures may use verified source images only when source fallback is allowed.",
);

assertContains(
  imageGeneration,
  /taskResults:\s*taskResultsSummary/,
  "Selected image task generation should expose taskResults on the returned image result.",
);

assertContains(
  imageGeneration,
  /if \(task\.mode === "keep"\) \{[\s\S]*const sourceImageUrl = await resolveDirectSourceImageUrl\(task\.url\)[\s\S]*imageUrls: \[sourceImageUrl\]/,
  "Keep-mode image tasks should route direct source images through browser-readable normalization and persistence.",
);

assertContains(
  imageGeneration,
  /async function materializeRemoteSourceImage\(url: string\)[\s\S]*sniffImageFormat\(buffer\)[\s\S]*convertHeicBufferToJpeg[\s\S]*persistRemoteSourceImage/,
  "Direct source-image normalization should sniff remote bytes and persist only browser-readable media.",
);

assertContains(
  imageGeneration,
  /function runImageTranscodeToJpeg\(inputFile: string,\s*outputFile: string\)[\s\S]*execFile\([\s\S]*"ffmpeg"[\s\S]*"-q:v"[\s\S]*"2"/,
  "Direct WebP source images should be converted to JPG with ffmpeg.",
);

assertContains(
  imageGeneration,
  /action: "Image task failed"[\s\S]*failedTask: `\$\{task\.label\}: \$\{message\}`/,
  "Non-recoverable image task failures should still be reported instead of being silently swallowed.",
);

console.log("Image task fallback check passed.");
