import { areCanvasPortKindsCompatible, canvasMediaMaskUsesImageInput, defaultCanvasMediaMaskConfig, validateCanvasMediaMaskConfig } from "./types";
import type { CanvasArtifact, CanvasBatchBindableField, CanvasGraph, CanvasNode, CanvasNodeConfig, CanvasNodeDefinition, CanvasNodeExecutionMode, CanvasNodeType, CanvasPortDefinition, CanvasScheduleParameterBinding } from "./types";
import { toApisImageRatios, toApisImageResolutions } from "../toapis-image-api";
import { normalizeImageModel, normalizeToApisRequestFormat } from "../image-model-options";
import { validateCanvasImageFilenamePrefix, validateCanvasImageOutputFolder } from "./save-images";
import { defaultImageProcessConfig, validateImageProcessConfig } from "./image-process-contract";
import { defaultLayerComposeConfig, validateLayerComposeConfig } from "./layer-compose-contract";
import { canvasPromptPresets, canvasVisionPresets, parseCanvasImageSelection, parseCanvasVideoTimestamps, resolveCanvasImageDimensions } from "./node-utils";
import { defaultCanvasSourceVideoProjectName, isCanvasSourceVideoSnapshotCurrent } from "./source-video-contract";
import { feishuPublishModeOptions, normalizeFeishuPublishMode } from "../feishu-publish-mode";
import { validateSeedanceReferenceConfig } from "./seedance-references";
import { canvasSubtitleStyleConfig, defaultCanvasSubtitleStyle, validateCanvasSubtitleStyle } from "./subtitle-style";
import { decodeCanvasSubtitleRevisionSnapshot } from "./subtitle-editor";
import { validateCanvasVideoLoaderConfig } from "./video-loader";
import { validateCanvasCollectionConfig } from "./content-collection";
import { createCanvasIterationDefinition } from "./iteration";
import { defaultReferenceMatchConfig, validateReferenceMatchConfig } from "./reference-match-contract";
import { canvasSwitchValuePortIds, parseCanvasSwitchIndex } from "./switch-any";
import { buildWonderImageRequest, validateWonderEndpoint, WONDER_IMAGE_DEFAULT_ENDPOINT, WONDER_IMAGE_DEFAULT_MODEL, WONDER_IMAGE_MAX_REFERENCES } from "../wonder-image-contract";

export const canvasGptImageReferencePortIds = Array.from({ length: 16 }, (_, index) => `image_${index + 1}`);
export const canvasWonderImageReferencePortIds = canvasGptImageReferencePortIds.slice(0, WONDER_IMAGE_MAX_REFERENCES);
// Preserve the original A–D handle IDs so saved graphs keep their connections.
export const canvasTextConcatenatePortIds = Array.from({ length: 16 }, (_, index) => `text_${String.fromCharCode(97 + index)}`);

const canvasNodeDefinitionVersions: CanvasNodeDefinition[] = [
  {
    type: "utility.reference-match", version: 1, label: "AI 参考图匹配",
    description: "根据原图或文字要求，在指定图库检索并看图选择参考素材，支持逐图迭代。",
    category: "utility", icon: "Search", color: "#0d9488", capability: "text_model",
    inputs: [
      { id: "image", label: "原图（单张，可选）", kind: "images" },
      { id: "instruction", label: "匹配要求", kind: "text", multiple: true },
    ],
    outputs: [{ id: "images", label: "匹配参考图", kind: "images" }, { id: "report", label: "匹配说明", kind: "text" }],
    fields: [
      { key: "libraryCollectionId", label: "图库范围", kind: "library-scope-picker" },
      { key: "instruction", label: "匹配要求", kind: "textarea", placeholder: "例如：选择同车型、同部位且角度接近的参考；或指定目标人物、场景、商品。" },
      { key: "maxReferences", label: "最多参考图", kind: "number", min: 1, max: 3 },
    ],
    defaultConfig: defaultReferenceMatchConfig,
  },
  {
    type: "utility.switch-any", version: 1, label: "Switch Any（编号切换）",
    description: "按从 0 开始的 index 原样输出一路值；index 可连接数字文本。其他上游按正常流程执行。",
    category: "utility", icon: "GitBranch", color: "#0891b2",
    inputs: [
      ...canvasSwitchValuePortIds.map((id): CanvasPortDefinition => ({ id, label: id, kind: "any" })),
      { id: "index", label: "index", kind: "text" },
    ],
    outputs: [{ id: "value", label: "value", kind: "any" }],
    fields: [{ key: "index", label: "index", kind: "number", min: 0, max: canvasSwitchValuePortIds.length - 1 }],
    defaultConfig: { index: 0 },
  },
  {
    type: "utility.image-iterate", version: 1, label: "逐图迭代", description: "对 1–18 张图片分别执行内部流程，按原顺序汇总结果。",
    category: "utility", icon: "Repeat", color: "#0f9f7f",
    inputs: [
      { id: "images", label: "逐张图片", kind: "images", required: true, multiple: true },
      { id: "text", label: "共享文字", kind: "text", multiple: true },
      { id: "references", label: "旧版共享参考图（优先）", kind: "images", multiple: true },
      ...canvasGptImageReferencePortIds.map((id, index): CanvasPortDefinition => ({ id, label: `共享参考图 ${index + 1}`, kind: "images" })),
    ],
    outputs: [{ id: "text", label: "汇总文字", kind: "text" }, { id: "images", label: "汇总图片", kind: "images" }],
    fields: [
      { key: "concurrency", label: "并发数", kind: "number", min: 1, max: 20 },
      { key: "failurePolicy", label: "成功条件", kind: "select", options: [{ value: "all", label: "全部成功" }, { value: "at-least-one", label: "至少一项成功" }] },
    ],
    defaultConfig: { concurrency: 4, failurePolicy: "all" },
  },
  {
    type: "input.iteration-item", version: 1, label: "当前迭代项", description: "由迭代运行注入当前图片、序号和共享输入。",
    category: "input", icon: "Image", color: "#0f9f7f", inputs: [],
    outputs: [
      { id: "images", label: "当前图片", kind: "images" }, { id: "index", label: "序号", kind: "text" },
      { id: "text", label: "共享文字", kind: "text" }, { id: "references", label: "共享参考图", kind: "images" },
    ],
    fields: [], defaultConfig: {},
  },
  {
    type: "input.text",
    version: 1,
    label: "文字",
    description: "输入提示词、标题或正文。",
    category: "input",
    icon: "Type",
    color: "#3b82f6",
    inputs: [],
    outputs: [{ id: "text", label: "文字", kind: "text" }],
    fields: [{ key: "text", label: "内容", kind: "textarea", placeholder: "输入要传给下游的文字" }],
    defaultConfig: { text: "" },
  },
  {
    type: "input.images",
    version: 1,
    label: "图片",
    description: "引用素材库、TOS 或本地媒体 URL。",
    category: "input",
    icon: "Image",
    color: "#0f9f7f",
    inputs: [],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [{ key: "urls", label: "图片 URL", kind: "url-list", placeholder: "每行一个图片 URL" }],
    defaultConfig: { urls: [] },
  },
  {
    type: "input.videos",
    version: 1,
    label: "视频素材",
    description: "引用现有视频作为下游输入。",
    category: "input",
    icon: "Video",
    color: "#e8791c",
    inputs: [],
    outputs: [{ id: "videos", label: "视频", kind: "videos" }],
    fields: [{ key: "urls", label: "视频 URL", kind: "url-list", placeholder: "每行一个视频 URL" }],
    defaultConfig: { urls: [] },
  },
  {
    type: "input.local-directory",
    version: 1,
    label: "本地目录",
    description: "扫描服务器绝对路径并按一级子目录输出图片、音乐和视频组。",
    category: "input",
    icon: "FolderOpen",
    color: "#0f766e",
    inputs: [],
    outputs: [
      { id: "images", label: "图片组", kind: "images" },
      { id: "audios", label: "音乐", kind: "audios" },
      { id: "videos", label: "视频", kind: "videos" },
    ],
    fields: [
      { key: "path", label: "服务器绝对路径", kind: "text", placeholder: "例如 Y:\\视频内容 或 \\\\server\\share\\media" },
      { key: "snapshotId", label: "快照 ID", kind: "text" },
      { key: "groupId", label: "组 ID", kind: "text" },
      { key: "selectedAudioId", label: "音乐 ID", kind: "text" },
    ],
    defaultConfig: { path: "", snapshotId: "", groupId: "", selectedAudioId: "" },
  },
  {
    type: "input.video-loader",
    version: 1,
    label: "视频加载",
    description: "从本地加载视频队列，普通运行输出当前选中的一个视频。",
    category: "input",
    icon: "FileUp",
    color: "#d45d2c",
    inputs: [],
    outputs: [{ id: "videos", label: "当前视频", kind: "videos" }],
    fields: [],
    defaultConfig: { videos: [], selectedVideoId: "" },
  },
  {
    type: "input.source-video",
    version: 1,
    label: "源视频",
    description: "解析链接、写入内容池并冻结可运行的视频快照。",
    category: "input",
    icon: "FileVideo2",
    color: "#c2410c",
    inputs: [],
    outputs: [{ id: "videos", label: "源视频", kind: "videos" }],
    fields: [
      { key: "sourceUrl", label: "源链接", kind: "text", placeholder: "粘贴平台分享链接或直接视频 URL" },
      { key: "projectName", label: "内容池项目", kind: "text", placeholder: defaultCanvasSourceVideoProjectName },
    ],
    defaultConfig: { sourceUrl: "", projectName: defaultCanvasSourceVideoProjectName },
  },
  {
    type: "input.content-collection",
    version: 1,
    label: "内容采集",
    description: "采集链接、平台 ID 或飞书编号，默认不打标；批量调度按来源独立处理。",
    category: "input",
    icon: "Download",
    color: "#2563eb",
    inputs: [],
    outputs: [
      { id: "title", label: "标题", kind: "text" },
      { id: "body", label: "正文", kind: "text" },
      { id: "source", label: "来源", kind: "text" },
      { id: "images", label: "图片", kind: "images" },
      { id: "videos", label: "视频", kind: "videos" },
    ],
    fields: [
      { key: "links", label: "来源链接 / ID / 飞书编号（每行一条）", kind: "textarea", placeholder: "粘贴来源；飞书编号请先选择对应平台，多条内容使用批量调度" },
      { key: "projectName", label: "内容池项目", kind: "text" },
      { key: "platform", label: "采集平台", kind: "select", options: [
        { value: "auto", label: "自动识别链接" }, { value: "xiaohongshu", label: "小红书" },
        { value: "douyin", label: "抖音" }, { value: "wechat_channels", label: "视频号" },
        { value: "weibo", label: "微博" }, { value: "xiaopeng_bbs", label: "小鹏社区" },
        { value: "dongchedi", label: "懂车帝" },
        { value: "feishu", label: "飞书编号" },
      ] },
      { key: "automaticTagging", label: "自动打标", kind: "boolean" },
      { key: "videoFrameOriginalReference", label: "提取视频参考帧", kind: "boolean" },
      { key: "enableVideoTranscription", label: "提取视频口播", kind: "boolean" },
    ],
    defaultConfig: { links: "", sourceLink: "", projectName: "画布内容采集", platform: "auto", automaticTagging: false, videoFrameOriginalReference: true, enableVideoTranscription: false },
  },
  {
    type: "input.content-pool",
    version: 1,
    label: "内容池素材",
    description: "选择内容池条目并冻结标题、正文和媒体快照。",
    category: "input",
    icon: "Database",
    color: "#2563eb",
    inputs: [],
    outputs: [
      { id: "title", label: "标题", kind: "text" },
      { id: "body", label: "正文", kind: "text" },
      { id: "source", label: "来源", kind: "text" },
      { id: "images", label: "图片", kind: "images" },
      { id: "videos", label: "视频", kind: "videos" },
    ],
    fields: [{ key: "sourceItemId", label: "内容池条目", kind: "content-pool-picker" }],
    defaultConfig: { sourceItemId: "", snapshotAt: "", snapshotTitle: "", snapshotBody: "", snapshotSourceUrl: "", snapshotImageUrls: [], snapshotVideoUrls: [] },
  },
  {
    type: "input.library-images",
    version: 1,
    label: "素材库图片",
    description: "从图片素材库选择并冻结有序图片快照。",
    category: "input",
    icon: "Library",
    color: "#15803d",
    inputs: [],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [{ key: "assetIds", label: "素材库图片", kind: "library-image-picker" }],
    defaultConfig: { assetIds: [], assetNames: [], urls: [], snapshotAt: "" },
  },
  {
    type: "input.copy-library",
    version: 1,
    label: "文案库",
    description: "选择文案并冻结标题、正文和标签快照。",
    category: "input",
    icon: "BookOpenText",
    color: "#b45309",
    inputs: [],
    outputs: [
      { id: "title", label: "标题", kind: "text" },
      { id: "body", label: "正文", kind: "text" },
    ],
    fields: [{ key: "entryId", label: "文案库记录", kind: "copy-library-picker" }],
    defaultConfig: { entryId: "", entryTitle: "", snapshotTitle: "", snapshotBody: "", snapshotTags: [], snapshotAt: "" },
  },
  {
    type: "input.competitor-workbook",
    version: 1,
    label: "竞品 Excel",
    description: "读取冻结的竞品工作簿行、正文和参数卡片。",
    category: "input",
    icon: "Sheet",
    color: "#0f766e",
    inputs: [],
    outputs: [
      { id: "title", label: "标题", kind: "text" },
      { id: "body", label: "正文", kind: "text" },
      { id: "card", label: "参数卡片", kind: "text" },
    ],
    fields: [
      { key: "path", label: "本地 .xlsx 路径", kind: "text", placeholder: "仅管理员可用的服务器绝对路径" },
      { key: "worksheet", label: "工作表", kind: "text", placeholder: "文案汇总" },
      { key: "rowNumber", label: "测试行号", kind: "number", min: 2, max: 100000 },
      { key: "cardIndex", label: "测试卡片", kind: "number", min: 1, max: 6 },
    ],
    defaultConfig: { path: "", worksheet: "文案汇总", rowNumber: 2, cardIndex: 1, snapshot: undefined, rowTitle: "", rowBody: "", cardText: "" },
  },
  {
    type: "model.qwen-image",
    version: 1,
    label: "Qwen-Image-3.0-Pro",
    description: "文生图或使用 1–3 张参考图编辑；地址和密钥在节点内填写。",
    category: "model",
    icon: "WandSparkles",
    color: "#d97706",
    inputs: [
      { id: "prompt", label: "提示词", kind: "text", multiple: true },
      { id: "references", label: "参考图（最多3张）", kind: "images", multiple: true },
    ],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [
      { key: "endpoint", label: "Qwen 请求地址", kind: "text", placeholder: "https://业务空间ID.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation" },
      { key: "prompt", label: "编辑 / 生成提示词", kind: "textarea", placeholder: "上游文字后追加本段指令" },
      { key: "count", label: "图片数量", kind: "number", min: 1, max: 6 },
      { key: "size", label: "输出尺寸", kind: "text", placeholder: "留空自动，例如 1024*1024" },
      { key: "promptExtend", label: "自动扩写提示词", kind: "boolean" },
    ],
    defaultConfig: { endpoint: "", prompt: "", count: 1, size: "", promptExtend: true },
    capability: "image_model",
    bypass: { inputPort: "references", outputPort: "images" },
  },
  {
    type: "model.wonder-image",
    version: 1,
    label: "Wonder Image",
    description: "万镜一刻文生图或使用 1–9 张参考图编辑；地址和密钥在节点内填写。",
    category: "model",
    icon: "WandSparkles",
    color: "#0f9f7f",
    inputs: [
      { id: "prompt", label: "提示词", kind: "text", multiple: true },
      { id: "references", label: "旧版参考图", kind: "images", multiple: true },
      ...canvasWonderImageReferencePortIds.map((id): CanvasPortDefinition => ({ id, label: id, kind: "images" })),
    ],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [
      { key: "endpoint", label: "Wonder 请求地址", kind: "select", options: [
        { value: "https://yike.cn-shanghai.aliyuncs.com/", label: "国内站 · 上海" },
        { value: "https://yike.ap-southeast-1.aliyuncs.com/", label: "国际站 · 新加坡" },
      ] },
      { key: "model", label: "模型 ID", kind: "text", placeholder: WONDER_IMAGE_DEFAULT_MODEL },
      { key: "prompt", label: "编辑 / 生成提示词", kind: "textarea", placeholder: "上游文字后追加本段指令" },
      { key: "count", label: "图片数量", kind: "number", min: 1, max: 4 },
      { key: "resolution", label: "分辨率", kind: "select", options: ["1K", "2K", "4K"].map((value) => ({ value, label: value })) },
      { key: "aspectRatio", label: "宽高比", kind: "select", options: ["16:9", "9:16", "4:3", "3:4", "1:1"].map((value) => ({ value, label: value })) },
    ],
    defaultConfig: { endpoint: WONDER_IMAGE_DEFAULT_ENDPOINT, model: WONDER_IMAGE_DEFAULT_MODEL, prompt: "", count: 1, resolution: "1K", aspectRatio: "16:9", referenceUrls: [] },
    capability: "image_model",
    bypass: { inputPort: "references", outputPort: "images" },
  },
  {
    type: "model.gemini",
    version: 1,
    label: "Gemini",
    description: "使用 Gemini 生成文本或理解最多 8 张图片。",
    category: "model",
    icon: "Sparkles",
    color: "#4285f4",
    inputs: [
      { id: "prompt", label: "输入文字", kind: "text", multiple: true },
      { id: "images", label: "图片", kind: "images", multiple: true },
    ],
    outputs: [{ id: "text", label: "结果", kind: "text" }],
    fields: [
      { key: "instruction", label: "节点指令", kind: "textarea" },
      { key: "model", label: "模型 ID", kind: "text", placeholder: "留空使用 Gemini 默认模型" },
    ],
    defaultConfig: { instruction: "请根据输入文字和图片完成任务，使用中文回答。", model: "" },
    capability: "text_model",
    bypass: { inputPort: "prompt", outputPort: "text" },
  },
  {
    type: "model.gpt-text",
    version: 1,
    label: "GPT 文本",
    description: "根据指令生成文本，也可结合上游文字。",
    category: "model",
    icon: "Sparkles",
    color: "#7c5ce7",
    inputs: [{ id: "prompt", label: "输入", kind: "text", multiple: true }],
    outputs: [{ id: "text", label: "结果", kind: "text" }],
    fields: [{ key: "instruction", label: "指令", kind: "textarea", placeholder: "例如：改写为小红书正文" }],
    defaultConfig: { instruction: "请根据输入生成适合社交媒体发布的中文内容。" },
    capability: "text_model",
    bypass: { inputPort: "prompt", outputPort: "text" },
  },
  {
    type: "model.gpt-image",
    version: 1,
    label: "GPT-Image-2",
    description: "生成图片或使用参考图编辑。",
    category: "model",
    icon: "WandSparkles",
    color: "#d9467c",
    inputs: [
      { id: "prompt", label: "提示词", kind: "text", required: true, multiple: true },
      { id: "references", label: "参考图", kind: "images", multiple: true },
    ],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [
      { key: "count", label: "数量", kind: "number", min: 1, max: 4 },
      {
        key: "size",
        label: "尺寸",
        kind: "select",
        options: [
          { value: "1024x1024", label: "1:1" },
          { value: "1024x1536", label: "2:3" },
          { value: "1536x1024", label: "3:2" },
        ],
      },
      {
        key: "quality",
        label: "质量",
        kind: "select",
        options: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
      },
    ],
    defaultConfig: { count: 1, size: "1024x1024", quality: "medium" },
    capability: "image_model",
    bypass: { inputPort: "references", outputPort: "images" },
  },
  {
    type: "model.gpt-vision",
    version: 1,
    label: "视觉理解",
    description: "分析最多 8 张图片并输出可用于下游的文字。",
    category: "model",
    icon: "ScanSearch",
    color: "#9333ea",
    inputs: [
      { id: "images", label: "图片", kind: "images", required: true, multiple: true },
      { id: "instruction", label: "用户提示词", kind: "text", multiple: true },
    ],
    outputs: [{ id: "text", label: "分析结果", kind: "text" }],
    fields: [
      { key: "preset", label: "分析预设", kind: "select", options: Object.keys(canvasVisionPresets).map((value) => ({ value, label: visionPresetLabel(value) })) },
      { key: "instruction", label: "默认节点指令", kind: "textarea", placeholder: "未连接用户提示词时，追加到分析预设" },
      { key: "maxImages", label: "最大图片数", kind: "number", min: 1, max: 8 },
    ],
    defaultConfig: { preset: "describe", instruction: "", maxImages: 8 },
    capability: "text_model",
  },
  {
    type: "model.seedance",
    version: 1,
    label: "Seedance 2.5",
    description: "通过火山方舟 Seedance 2.5 生成或编辑 4-15 秒视频。",
    category: "model",
    icon: "Clapperboard",
    color: "#ef4444",
    inputs: [
      { id: "prompt", label: "外部提示词", kind: "text", multiple: true },
      { id: "images", label: "参考图", kind: "images", multiple: true },
      { id: "videos", label: "参考视频", kind: "videos", multiple: true },
    ],
    outputs: [{ id: "videos", label: "视频", kind: "videos" }],
    fields: [
      { key: "duration", label: "时长（秒）", kind: "number", min: 4, max: 15 },
      {
        key: "ratio",
        label: "比例",
        kind: "select",
        options: ["9:16", "16:9", "1:1", "3:4", "4:3", "21:9"].map((value) => ({ value, label: value })),
      },
      {
        key: "resolution",
        label: "清晰度",
        kind: "select",
        options: [
          { value: "720p", label: "720p" },
          { value: "1080p", label: "1080p" },
        ],
      },
      { key: "generateAudio", label: "生成音频", kind: "boolean" },
      { key: "watermark", label: "添加水印", kind: "boolean" },
      {
        key: "complianceRisk",
        label: "合规风险",
        kind: "select",
        options: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高（禁止提交）" },
        ],
      },
    ],
    defaultConfig: {
      prompt: "",
      referenceUrls: [],
      mentionIds: [],
      mentionUrls: [],
      duration: 8,
      ratio: "9:16",
      resolution: "720p",
      generateAudio: true,
      watermark: true,
      complianceRisk: "low",
    },
    capability: "video_model",
    bypass: { inputPort: "videos", outputPort: "videos" },
  },
  {
    type: "utility.image-preview",
    version: 1,
    label: "图片预览",
    description: "保留并输出上游最近一次成功图片结果。",
    category: "utility",
    icon: "Images",
    color: "#0d9488",
    inputs: [{ id: "images", label: "图片", kind: "images", required: true }],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [],
    defaultConfig: {},
    bypass: { inputPort: "images", outputPort: "images" },
    passiveSink: true,
  },
  {
    type: "utility.save-images",
    version: 1,
    label: "保存图片",
    description: "填写目录后自动保存到运行应用的电脑，留空则仅提供浏览器下载。",
    category: "utility",
    icon: "Download",
    color: "#0f766e",
    inputs: [{ id: "images", label: "图片", kind: "images", required: true, multiple: true }],
    outputs: [],
    fields: [
      { key: "filenamePrefix", label: "文件名前缀", kind: "text", placeholder: "FluxPost" },
      { key: "outputFolder", label: "保存目录", kind: "text", placeholder: "D:\\图片输出 或 output（留空仅下载）" },
    ],
    defaultConfig: { filenamePrefix: "FluxPost" },
    passiveSink: true,
  },
  {
    type: "utility.display-any",
    version: 1,
    label: "展示任何",
    description: "展示任意上游节点的输出内容。",
    category: "utility",
    icon: "Eye",
    color: "#7c3aed",
    inputs: [{ id: "value", label: "任意", kind: "any", required: true }],
    outputs: [],
    fields: [],
    defaultConfig: {},
    passiveSink: true,
  },
  {
    type: "utility.video-reconstruct",
    version: 1,
    label: "视频内容重构",
    description: "保留源视频第一音轨，以单图或循环视频替换画面。",
    category: "utility",
    icon: "RefreshCw",
    color: "#0891b2",
    inputs: [
      { id: "source", label: "源视频", kind: "videos", required: true },
      { id: "replacement", label: "替代画面", kind: "visual", required: true },
    ],
    outputs: [{ id: "videos", label: "重构视频", kind: "videos" }],
    fields: [],
    defaultConfig: {},
    bypass: { inputPort: "source", outputPort: "videos" },
  },
  {
    type: "utility.image-slideshow",
    version: 1,
    label: "图片合成视频",
    description: "将图片组与一首音乐合成为社交视频。",
    category: "utility",
    icon: "Film",
    color: "#db2777",
    inputs: [
      { id: "images", label: "图片组", kind: "images", required: true, multiple: true },
      { id: "audio", label: "音乐", kind: "audios", required: true },
      { id: "title", label: "标题", kind: "text" },
      { id: "body", label: "正文", kind: "text" },
    ],
    outputs: [{ id: "videos", label: "成片", kind: "videos" }],
    fields: [
      { key: "duration", label: "时长（秒）", kind: "number", min: 1, max: 600 },
      { key: "ratio", label: "比例", kind: "select", options: ["9:16", "3:4", "1:1", "16:9"].map((value) => ({ value, label: value })) },
      { key: "transition", label: "转场", kind: "select", options: [{ value: "beat", label: "音乐节拍" }, { value: "smooth", label: "均匀平滑" }, { value: "none", label: "无转场" }] },
      { key: "motion", label: "轻微推拉", kind: "boolean" },
      { key: "titleText", label: "标题（静态）", kind: "textarea" },
      { key: "bodyText", label: "正文（静态）", kind: "textarea" },
      { key: "fontFamily", label: "字体", kind: "text" },
      { key: "titleFontSize", label: "标题字号", kind: "number", min: 24, max: 160 },
      { key: "bodyFontSize", label: "正文字号", kind: "number", min: 20, max: 120 },
      { key: "fontWeight", label: "字重", kind: "select", options: [{ value: "400", label: "常规" }, { value: "500", label: "中等" }, { value: "700", label: "粗体" }] },
      { key: "autoScale", label: "自动缩放", kind: "boolean" },
      { key: "lineHeight", label: "行距", kind: "number", min: 1, max: 2 },
      { key: "textAlign", label: "对齐", kind: "select", options: [{ value: "left", label: "左" }, { value: "center", label: "中" }, { value: "right", label: "右" }] },
      { key: "textColor", label: "文字颜色", kind: "text" },
      { key: "outlineColor", label: "描边颜色", kind: "text" },
      { key: "outlineWidth", label: "描边", kind: "number", min: 0, max: 12 },
      { key: "shadow", label: "阴影", kind: "boolean" },
      { key: "backgroundColor", label: "背景颜色", kind: "text" },
      { key: "backgroundOpacity", label: "背景透明度", kind: "number", min: 0, max: 1 },
      { key: "textPadding", label: "内边距", kind: "number", min: 0, max: 80 },
      { key: "titleX", label: "标题 X", kind: "number", min: 0.05, max: 0.95 },
      { key: "titleY", label: "标题 Y", kind: "number", min: 0.05, max: 0.95 },
      { key: "titleWidth", label: "标题宽度", kind: "number", min: 0.1, max: 0.9 },
      { key: "bodyX", label: "正文 X", kind: "number", min: 0.05, max: 0.95 },
      { key: "bodyY", label: "正文 Y", kind: "number", min: 0.05, max: 0.95 },
      { key: "bodyWidth", label: "正文宽度", kind: "number", min: 0.1, max: 0.9 },
    ],
    defaultConfig: { duration: 10, ratio: "9:16", transition: "beat", motion: true, titleText: "", bodyText: "", fontFamily: "Microsoft YaHei", titleFontSize: 64, bodyFontSize: 42, fontWeight: "700", autoScale: true, lineHeight: 1.2, textAlign: "center", textColor: "#ffffff", outlineColor: "#000000", outlineWidth: 4, shadow: true, backgroundColor: "#000000", backgroundOpacity: 0, textPadding: 16, titleX: 0.5, titleY: 0.1, titleWidth: 0.9, bodyX: 0.5, bodyY: 0.72, bodyWidth: 0.9 },
    capability: "video_model",
  },
  {
    type: "utility.prompt-template",
    version: 1,
    label: "提示词模板",
    description: "按连接顺序把多路文字填入可复用模板。",
    category: "utility",
    icon: "Braces",
    color: "#475569",
    inputs: [{ id: "values", label: "文字", kind: "text", required: true, multiple: true }],
    outputs: [{ id: "text", label: "提示词", kind: "text" }],
    fields: [
      { key: "preset", label: "预设", kind: "select", options: Object.keys(canvasPromptPresets).map((value) => ({ value, label: promptPresetLabel(value) })) },
      { key: "template", label: "自定义模板", kind: "textarea", placeholder: "使用 {{input}} 或 {{input1}}" },
    ],
    defaultConfig: { preset: "custom", template: "{{input}}" },
    bypass: { inputPort: "values", outputPort: "text" },
  },
  {
    type: "utility.text-concatenate",
    version: 1,
    label: "文本拼接",
    description: "按接口编号拼接最多 16 路文本，连接后自动展开下一路。",
    category: "utility",
    icon: "Combine",
    color: "#16a34a",
    inputs: canvasTextConcatenatePortIds.map((id, index): CanvasPortDefinition => ({ id, label: `文本 ${index + 1}`, kind: "text" })),
    outputs: [{ id: "text", label: "文字", kind: "text" }],
    fields: [
      { key: "delimiter", label: "分隔符", kind: "text", placeholder: "例如：\\n" },
      { key: "clean_whitespace", label: "清理首尾空白", kind: "boolean" },
    ],
    defaultConfig: { delimiter: ", ", clean_whitespace: false },
  },
  {
    type: "utility.prompt-switch",
    version: 1,
    label: "提示词 Switch",
    description: "按批次策略选择一条生图提示词。",
    category: "utility",
    icon: "GitBranch",
    color: "#0891b2",
    inputs: [
      { id: "scene", label: "场景参考", kind: "text", required: true },
      { id: "sceneModification", label: "场景+改装参考", kind: "text", required: true },
      { id: "scenePerson", label: "场景+人物参考", kind: "text", required: true },
    ],
    outputs: [{ id: "text", label: "提示词", kind: "text" }],
    fields: [{
      key: "strategy",
      label: "当前策略",
      kind: "select",
      options: [
        { value: "scene", label: "场景参考" },
        { value: "scene-modification", label: "场景+改装参考" },
        { value: "scene-person", label: "场景+人物参考" },
      ],
    }],
    defaultConfig: { strategy: "scene" },
  },
  {
    type: "utility.text-split",
    version: 1,
    label: "文本拆分",
    description: "按首行或分隔符拆成首段和剩余文本。",
    category: "utility",
    icon: "Split",
    color: "#64748b",
    inputs: [{ id: "text", label: "文字", kind: "text", required: true }],
    outputs: [{ id: "head", label: "首段", kind: "text" }, { id: "tail", label: "剩余", kind: "text" }],
    fields: [
      { key: "mode", label: "拆分方式", kind: "select", options: [{ value: "first-line", label: "第一行" }, { value: "delimiter", label: "自定义分隔符" }] },
      { key: "delimiter", label: "分隔符", kind: "text", placeholder: "例如：---" },
    ],
    defaultConfig: { mode: "first-line", delimiter: "---" },
  },
  {
    type: "utility.image-select",
    version: 1,
    label: "图片选择",
    description: "按从 1 开始的序号保留或跳过图片。",
    category: "utility",
    icon: "ListOrdered",
    color: "#0f766e",
    inputs: [{ id: "images", label: "图片", kind: "images", required: true, multiple: true }],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [
      { key: "mode", label: "选择方式", kind: "select", options: [{ value: "keep", label: "保留指定图片" }, { value: "skip", label: "跳过指定图片" }] },
      { key: "indices", label: "图片序号", kind: "text", placeholder: "例如：1,3,2" },
    ],
    defaultConfig: { mode: "keep", indices: "1" },
    bypass: { inputPort: "images", outputPort: "images" },
  },
  {
    type: "utility.image-transform",
    version: 1,
    label: "图片变换",
    description: "本地裁剪、缩放并转换图片格式。",
    category: "utility",
    icon: "Crop",
    color: "#0369a1",
    inputs: [{ id: "images", label: "图片", kind: "images", required: true, multiple: true }],
    outputs: [{ id: "images", label: "图片", kind: "images" }],
    fields: [
      { key: "preset", label: "尺寸预设", kind: "select", options: [{ value: "xiaohongshu", label: "小红书 3:4" }, { value: "square", label: "方图" }, { value: "landscape", label: "横图 16:9" }, { value: "custom", label: "自定义" }] },
      { key: "width", label: "宽度", kind: "number", min: 64, max: 4096 },
      { key: "height", label: "高度", kind: "number", min: 64, max: 4096 },
      { key: "fit", label: "适配", kind: "select", options: [{ value: "cover", label: "裁剪填满" }, { value: "contain", label: "完整包含" }] },
      { key: "format", label: "格式", kind: "select", options: [{ value: "jpeg", label: "JPEG" }, { value: "png", label: "PNG" }, { value: "webp", label: "WebP" }] },
      { key: "quality", label: "质量", kind: "number", min: 1, max: 100 },
    ],
    defaultConfig: { preset: "xiaohongshu", width: 1080, height: 1440, fit: "cover", format: "jpeg", quality: 90 },
    bypass: { inputPort: "images", outputPort: "images" },
  },
  {
    type: "utility.image-process",
    version: 1,
    label: "图片处理",
    description: "高质量压缩、目标体积、等比缩放与格式转换，支持整组图片。",
    category: "utility",
    icon: "Maximize2",
    color: "#0369a1",
    inputs: [{ id: "images", label: "原始图片", kind: "images", required: true, multiple: true }],
    outputs: [{ id: "images", label: "处理后图片", kind: "images" }],
    fields: [],
    defaultConfig: { ...defaultImageProcessConfig },
    bypass: { inputPort: "images", outputPort: "images" },
  },
  {
    type: "utility.layer-compose",
    version: 1,
    label: "图层合成",
    description: "设置成品分辨率，自由叠放、等比缩放和裁剪图片与视频图层。",
    category: "utility", icon: "Layers3", color: "#0f766e",
    inputs: [{ id: "images", label: "图片素材", kind: "images", multiple: true }, { id: "videos", label: "视频素材", kind: "videos", multiple: true }],
    outputs: [{ id: "images", label: "合成图片", kind: "images" }, { id: "videos", label: "合成视频", kind: "videos" }],
    fields: [], defaultConfig: { composition: defaultLayerComposeConfig() },
  },
  {
    type: "utility.media-mask",
    version: 1,
    label: "遮罩",
    description: "对图片或视频应用可配置的区域遮挡、模糊、马赛克或图片覆盖。",
    category: "utility",
    icon: "Scan",
    color: "#0f766e",
    inputs: [
      { id: "images", label: "图片", kind: "images", multiple: true },
      { id: "videos", label: "视频", kind: "videos", multiple: true },
      { id: "overlayImages", label: "遮罩图片", kind: "images" },
    ],
    outputs: [
      { id: "images", label: "遮罩图片", kind: "images" },
      { id: "videos", label: "遮罩视频", kind: "videos" },
    ],
    fields: [],
    defaultConfig: { mask: structuredClone(defaultCanvasMediaMaskConfig) },
  },
  {
    type: "utility.video-frames",
    version: 1,
    label: "视频抽帧",
    description: "按封面、等间隔或指定时间点提取图片。",
    category: "utility",
    icon: "Film",
    color: "#c2410c",
    inputs: [{ id: "videos", label: "视频", kind: "videos", required: true, multiple: true }],
    outputs: [{ id: "images", label: "帧图片", kind: "images" }],
    fields: [
      { key: "mode", label: "抽帧方式", kind: "select", options: [{ value: "cover", label: "封面" }, { value: "even", label: "等间隔" }, { value: "timestamps", label: "指定时间点" }] },
      { key: "coverSeconds", label: "封面秒数", kind: "number", min: 0, max: 86400 },
      { key: "count", label: "每个视频帧数", kind: "number", min: 1, max: 20 },
      { key: "timestamps", label: "时间点（秒）", kind: "text", placeholder: "0.5,2,5" },
      { key: "maxEdge", label: "最长边", kind: "number", min: 320, max: 1920 },
      { key: "quality", label: "JPEG 质量", kind: "number", min: 1, max: 100 },
    ],
    defaultConfig: { mode: "even", coverSeconds: 0.5, count: 4, timestamps: "0.5,2,5", maxEdge: 1920, quality: 90 },
  },
  {
    type: "utility.video-subtitles",
    version: 1,
    label: "视频字幕",
    description: "自动识别视频语音并烧录可配置的硬字幕。",
    category: "utility",
    icon: "Captions",
    color: "#b45309",
    inputs: [{ id: "videos", label: "视频", kind: "videos", required: true }],
    outputs: [
      { id: "videos", label: "字幕视频", kind: "videos" },
      { id: "text", label: "字幕文本", kind: "text" },
    ],
    fields: [
      { key: "fontFamily", label: "字体", kind: "text" },
      { key: "fontSizePercent", label: "字号比例", kind: "number", min: 2, max: 12 },
      { key: "bold", label: "粗体", kind: "boolean" },
      { key: "textColor", label: "文字颜色", kind: "text" },
      { key: "outlineColor", label: "描边颜色", kind: "text" },
      { key: "outlineWidthPercent", label: "描边宽度", kind: "number", min: 0, max: 1.5 },
      { key: "backgroundEnabled", label: "背景", kind: "boolean" },
      { key: "backgroundColor", label: "背景颜色", kind: "text" },
      { key: "backgroundOpacity", label: "背景不透明度", kind: "number", min: 0, max: 100 },
      { key: "verticalPosition", label: "垂直位置", kind: "select", options: [{ value: "top", label: "顶部" }, { value: "middle", label: "居中" }, { value: "bottom", label: "底部" }] },
      { key: "horizontalAlign", label: "水平对齐", kind: "select", options: [{ value: "left", label: "左对齐" }, { value: "center", label: "居中" }, { value: "right", label: "右对齐" }] },
      { key: "verticalMarginPercent", label: "垂直边距", kind: "number", min: 0, max: 30 },
      { key: "maxCharsPerLine", label: "每行最大字数", kind: "number", min: 8, max: 30 },
    ],
    defaultConfig: canvasSubtitleStyleConfig(defaultCanvasSubtitleStyle),
    capability: "text_model",
    bypass: { inputPort: "videos", outputPort: "videos" },
  },
  {
    type: "compose.social-post",
    version: 1,
    label: "内容组装",
    description: "把标题、正文和媒体组装为可审核内容。",
    category: "compose",
    icon: "PanelsTopLeft",
    color: "#64748b",
    inputs: [
      { id: "title", label: "标题", kind: "text" },
      { id: "body", label: "正文", kind: "text", required: true },
      { id: "vehicle", label: "车型", kind: "text" },
      { id: "images", label: "图片", kind: "images", multiple: true },
      { id: "videos", label: "视频", kind: "videos", multiple: true },
    ],
    outputs: [{ id: "post", label: "内容", kind: "socialPost" }],
    fields: [
      { key: "fallbackTitle", label: "默认标题", kind: "text", placeholder: "上游未连接标题时使用" },
      { key: "requireReview", label: "是否需要审查", kind: "boolean" },
    ],
    defaultConfig: { fallbackTitle: "画布生成内容", requireReview: true },
  },
  {
    type: "publish.feishu",
    version: 1,
    label: "飞书发布",
    description: "将组装内容加入现有飞书发布队列。",
    category: "publish",
    icon: "Send",
    color: "#155eef",
    inputs: [{ id: "post", label: "内容", kind: "socialPost", required: true }],
    outputs: [{ id: "job", label: "发布任务", kind: "publishJobRef" }],
    fields: [],
    defaultConfig: {},
    capability: "external_write",
  },
];

export function orderedCanvasGptImageInputs(inputs: Record<string, CanvasArtifact[]>) {
  return ["references", ...canvasGptImageReferencePortIds].flatMap((id) => inputs[id] || []);
}

export function resolveCanvasWonderImageReferences(node: CanvasNode, inputs: Record<string, CanvasArtifact[]>) {
  const ordered = [
    ...normalizeUrlList(node.config.referenceUrls).map((url) => ({ url })),
    ...["references", ...canvasWonderImageReferencePortIds].flatMap((id) => inputs[id] || [])
      .flatMap((artifact) => artifact.kind === "images" ? artifact.items : []),
  ];
  const seen = new Set<string>();
  const references = ordered.filter((item) => {
    const url = item.url.trim();
    if (!url || seen.has(url)) return false;
    seen.add(url);
    return true;
  }).map((item) => ({ ...item, url: item.url.trim() }));
  if (references.length > WONDER_IMAGE_MAX_REFERENCES) throw new Error("Wonder Image: 合并后的参考图最多支持 9 张，请移除多余图片。");
  return references;
}

export function getCanvasVisibleInputPorts(node: CanvasNode, connectedPortIds: Iterable<string> = []): CanvasPortDefinition[] {
  const inputs = getCanvasNodeDefinition(node.type, node.version)?.inputs || [];
  if (node.type === "utility.switch-any") {
    const connected = new Set(connectedPortIds);
    const lastConnected = canvasSwitchValuePortIds.findLastIndex((id) => connected.has(id));
    return [...inputs.slice(0, Math.min(lastConnected + 2, canvasSwitchValuePortIds.length)), inputs[inputs.length - 1]];
  }
  if (node.type !== "utility.text-concatenate" && node.type !== "model.wonder-image" && node.type !== "utility.image-iterate" && (node.type !== "model.gpt-image" || node.version < 2)) return inputs;
  const referencePortIds = node.type === "utility.text-concatenate" ? canvasTextConcatenatePortIds
    : node.type === "model.wonder-image" ? canvasWonderImageReferencePortIds : canvasGptImageReferencePortIds;
  const connected = new Set(connectedPortIds);
  const lastConnected = referencePortIds.findLastIndex((id) => connected.has(id));
  const visible = new Set(referencePortIds.slice(0, Math.min(lastConnected + 2, referencePortIds.length)));
  return inputs.filter((port) => port.id === "references" ? connected.has(port.id) : !referencePortIds.includes(port.id) || visible.has(port.id));
}

export function getCanvasBypassRouting(node: CanvasNode, availablePortIds: Iterable<string>): {
  routes: Array<{ inputPorts: string[]; outputPort: string }>;
  error?: string;
} {
  const definition = getCanvasNodeDefinition(node.type, node.version);
  const label = `${node.label?.trim() || definition?.label || node.type} (${node.id})`;
  if (!definition) return { routes: [], error: `${label}: unknown node type.` };
  if (node.type === "utility.reference-match") return { routes: [], error: `${label} 不能旁路：原图不能代替自动匹配的图库参考。` };
  const available = new Set(availablePortIds);
  if (node.type === "utility.switch-any") {
    // A connected index is resolved at runtime; never merge the value inputs.
    if (available.has("index")) return { routes: [{ inputPorts: ["index"], outputPort: "value" }] };
    const index = parseCanvasSwitchIndex(node.config.index);
    const inputPort = `value${index}`;
    return {
      routes: [{ inputPorts: [inputPort], outputPort: "value" }],
      ...(index === undefined || !available.has(inputPort) ? { error: `${label}: index 无效或选中的 ${inputPort} 没有可用结果。` } : {}),
    };
  }
  if (definition.bypass) {
    let inputPorts = [definition.bypass.inputPort];
    if (node.type === "model.wonder-image" || (node.type === "model.gpt-image" && node.version >= 2)) {
      const numbered = node.type === "model.wonder-image" ? canvasWonderImageReferencePortIds : canvasGptImageReferencePortIds;
      const connected = ["references", ...numbered].filter((id) => available.has(id));
      if (connected.length || (node.type === "model.wonder-image" && normalizeUrlList(node.config.referenceUrls).length)) inputPorts = connected;
    }
    const missing = inputPorts.find((id) => !available.has(id));
    return {
      routes: [{ inputPorts, outputPort: definition.bypass.outputPort }],
      ...(missing ? { error: `${label} cannot bypass output ${definition.bypass.outputPort}: input ${missing} is unavailable.` } : {}),
    };
  }
  const outputs = node.type === "utility.image-iterate"
    ? definition.outputs.filter((port) => Object.hasOwn(node.iteration?.outputs || {}, port.id))
    : definition.outputs;
  const routes: Array<{ inputPorts: string[]; outputPort: string }> = [];
  for (const output of outputs) {
    const candidates = definition.inputs.filter((input) => available.has(input.id) && areCanvasPortKindsCompatible(output.kind, input.kind));
    if (candidates.length !== 1) {
      const reason = candidates.length
        ? `ambiguous upstream inputs ${candidates.map((input) => `${input.label} (${input.id})`).join(", ")}`
        : `no compatible upstream input for ${output.kind}`;
      return { routes: [], error: `${label} cannot bypass output ${output.label} (${output.id}): ${reason}.` };
    }
    routes.push({ inputPorts: [candidates[0].id], outputPort: output.id });
  }
  return { routes };
}

export function getCanvasRequiredInputPorts(node: CanvasNode, availablePortIds: Iterable<string>): CanvasPortDefinition[] {
  const definition = getCanvasNodeDefinition(node.type, node.version);
  if (node.type === "utility.switch-any") {
    const available = new Set(availablePortIds);
    const selected = available.has("index") ? "index" : `value${parseCanvasSwitchIndex(node.config.index)}`;
    return definition?.inputs.filter((input) => input.id === selected) || [];
  }
  if (getCanvasNodeExecutionMode(node) === "bypass") {
    const routing = getCanvasBypassRouting(node, availablePortIds);
    // Ordered reference inputs are alternatives, not individually required ports.
    if (!routing.error && (node.type === "model.wonder-image" || (node.type === "model.gpt-image" && node.version >= 2))) return [];
    const ports = new Set(routing.routes.flatMap((route) => route.inputPorts));
    return definition?.inputs.filter((input) => ports.has(input.id)) || [];
  }
  if (node.type === "utility.media-mask" && canvasMediaMaskUsesImageInput(node.config.mask)) {
    return definition?.inputs.filter((input) => input.required || input.id === "overlayImages") || [];
  }
  return definition?.inputs.filter((input) => input.required) || [];
}

const gptImageV2Definition: CanvasNodeDefinition = {
  type: "model.gpt-image",
  version: 2,
  label: "GPT-Image-2",
  description: "通用多图生成与编辑，最多 16 张参考图片。",
  category: "model",
  icon: "WandSparkles",
  color: "#d9467c",
  inputs: [
    { id: "prompt", label: "提示词", kind: "text", required: true, multiple: true },
    { id: "references", label: "旧版参考图", kind: "images", multiple: true },
    ...canvasGptImageReferencePortIds.map((id): CanvasPortDefinition => ({ id, label: id, kind: "images" })),
  ],
  outputs: [{ id: "images", label: "图片", kind: "images" }],
  fields: [
    { key: "ratio", label: "比例", kind: "select", options: toApisImageRatios.map((value) => ({ value, label: value })) },
    { key: "resolution", label: "分辨率", kind: "select", options: toApisImageResolutions.map((value) => ({ value, label: value.toUpperCase() })) },
    { key: "quality", label: "质量", kind: "select", options: ["low", "medium", "high", "xhigh", "max"].map((value) => ({ value, label: value })) },
    { key: "count", label: "输出数量", kind: "number", min: 1, max: 10 },
    { key: "background", label: "背景", kind: "select", options: [{ value: "auto", label: "默认" }, { value: "transparent", label: "透明" }] },
    { key: "outputFormat", label: "格式", kind: "select", options: [{ value: "png", label: "PNG" }, { value: "jpeg", label: "JPEG" }] },
    { key: "outputCompression", label: "JPEG 压缩", kind: "number", min: 0, max: 100 },
  ],
  defaultConfig: {
    referenceUrls: [],
    ratio: "1:1",
    resolution: "1k",
    quality: "medium",
    count: 1,
    background: "auto",
    outputFormat: "png",
    outputCompression: 100,
  },
  capability: "image_model",
  bypass: { inputPort: "references", outputPort: "images" },
};

const promptSwitchV2Definition: CanvasNodeDefinition = {
  type: "utility.prompt-switch",
  version: 2,
  label: "提示词 Switch",
  description: "从三路文字节点中选择一路生图提示词。",
  category: "utility",
  icon: "GitBranch",
  color: "#0891b2",
  inputs: [
    { id: "input1", label: "输入 1", kind: "text", required: true },
    { id: "input2", label: "输入 2", kind: "text", required: true },
    { id: "input3", label: "输入 3", kind: "text", required: true },
  ],
  outputs: [{ id: "text", label: "提示词", kind: "text" }],
  fields: [{
    key: "selectedInput",
    label: "选择输入",
    kind: "select",
    options: [
      { value: "1", label: "输入 1" },
      { value: "2", label: "输入 2" },
      { value: "3", label: "输入 3" },
    ],
  }],
  defaultConfig: { selectedInput: "1" },
};

const textSplitV2Definition: CanvasNodeDefinition = {
  type: "utility.text-split",
  version: 2,
  label: "文本分割",
  description: "按第一行或指定的第 N 个分隔符拆出标题和正文。",
  category: "utility",
  icon: "Split",
  color: "#64748b",
  inputs: [{ id: "text", label: "文字", kind: "text", required: true }],
  outputs: [{ id: "head", label: "标题", kind: "text" }, { id: "tail", label: "正文", kind: "text" }],
  fields: [
    { key: "mode", label: "分割方式", kind: "select", options: [{ value: "first-line", label: "第一行" }, { value: "delimiter", label: "自定义分隔符" }] },
    { key: "delimiter", label: "分隔符", kind: "text", placeholder: "例如：---" },
    { key: "delimiterIndex", label: "第几个分隔符", kind: "number", min: 1 },
  ],
  defaultConfig: { mode: "first-line", delimiter: "---", delimiterIndex: 1 },
};

const gptImageEachV1Definition: CanvasNodeDefinition = {
  type: "model.gpt-image-each",
  version: 1,
  label: "逐图 GPT 重构",
  description: "将 1–18 张图片分别提交给 GPT-Image-2，按原顺序聚合成功结果。",
  category: "model",
  icon: "GalleryHorizontalEnd",
  color: "#c0265e",
  inputs: [
    { id: "images", label: "图片组", kind: "images", required: true, multiple: true },
    { id: "prompt", label: "共享提示词", kind: "text", required: true, multiple: true },
  ],
  outputs: [
    { id: "images", label: "重构图片", kind: "images" },
    { id: "report", label: "处理报告", kind: "text" },
  ],
  fields: [
    { key: "concurrency", label: "并发数", kind: "number", min: 1, max: 20 },
    { key: "background", label: "背景", kind: "select", options: [{ value: "auto", label: "默认" }, { value: "transparent", label: "透明" }] },
    { key: "ratio", label: "比例", kind: "select", options: toApisImageRatios.map((value) => ({ value, label: value })) },
    { key: "resolution", label: "分辨率", kind: "select", options: toApisImageResolutions.map((value) => ({ value, label: value.toUpperCase() })) },
    { key: "quality", label: "质量", kind: "select", options: ["low", "medium", "high", "xhigh", "max"].map((value) => ({ value, label: value })) },
    { key: "outputFormat", label: "格式", kind: "select", options: [{ value: "png", label: "PNG" }, { value: "jpeg", label: "JPEG" }] },
    { key: "outputCompression", label: "JPEG 压缩", kind: "number", min: 0, max: 100 },
  ],
  defaultConfig: {
    concurrency: 8,
    background: "auto",
    ratio: "1:1",
    resolution: "1k",
    quality: "medium",
    outputFormat: "png",
    outputCompression: 100,
  },
  capability: "image_model",
  bypass: { inputPort: "images", outputPort: "images" },
};

const gptImageEachV2Definition: CanvasNodeDefinition = {
  ...gptImageEachV1Definition,
  version: 2,
  description: "逐张处理原图，并为每次 GPT-Image-2 请求附加同一组共享参考图。",
  inputs: [
    { id: "images", label: "待重构图片组", kind: "images", required: true, multiple: true },
    { id: "references", label: "共享参考图", kind: "images", multiple: true },
    { id: "prompt", label: "共享提示词", kind: "text", required: true, multiple: true },
  ],
};

const feishuPublishV2Definition: CanvasNodeDefinition = {
  type: "publish.feishu",
  version: 2,
  label: "飞书发布",
  description: "按所选内容类别加入现有飞书发布队列。",
  category: "publish",
  icon: "Send",
  color: "#155eef",
  inputs: [{ id: "post", label: "内容", kind: "socialPost", required: true }],
  outputs: [{ id: "job", label: "发布任务", kind: "publishJobRef" }],
  fields: [{ key: "publishMode", label: "写入模式", kind: "select", options: [...feishuPublishModeOptions] }],
  defaultConfig: { publishMode: "full" },
  capability: "external_write",
};

export const canvasNodeDefinitions = canvasNodeDefinitionVersions.map((definition) =>
  definition.type === "model.gpt-image"
    ? gptImageV2Definition
    : definition.type === "utility.prompt-switch"
      ? promptSwitchV2Definition
    : definition.type === "utility.text-split"
      ? textSplitV2Definition
    : definition.type === "publish.feishu"
      ? feishuPublishV2Definition
      : definition,
).concat(gptImageEachV2Definition);

const definitionMap = new Map(canvasNodeDefinitions.map((definition) => [definition.type, definition]));
const definitionVersionMap = new Map(
  [...canvasNodeDefinitionVersions, gptImageV2Definition, gptImageEachV1Definition, gptImageEachV2Definition, promptSwitchV2Definition, textSplitV2Definition, feishuPublishV2Definition].map((definition) => [`${definition.type}@${definition.version}`, definition]),
);

export function getCanvasNodeDefinition(type: CanvasNodeType, version?: number) {
  return version === undefined ? definitionMap.get(type) : definitionVersionMap.get(`${type}@${version}`);
}

export function canvasBatchBindingKey(binding: CanvasScheduleParameterBinding) {
  return JSON.stringify([binding.nodeId, binding.innerNodeId ?? null, binding.fieldKey]);
}

export function resolveCanvasBatchBindingNode(graph: CanvasGraph, binding: CanvasScheduleParameterBinding) {
  const outer = graph.nodes.find((node) => node.id === binding.nodeId);
  if (binding.innerNodeId === undefined) return outer;
  if (typeof binding.innerNodeId !== "string" || !binding.innerNodeId.trim() || outer?.type !== "utility.image-iterate") return undefined;
  return outer.iteration?.graph.nodes.find((node) => node.id === binding.innerNodeId);
}

export function getCanvasBatchBindings(graph: CanvasGraph) {
  return graph.nodes.flatMap((outer) => {
    const targets: Array<{ node: CanvasNode; region?: CanvasNode }> = [{ node: outer }];
    if (outer.type === "utility.image-iterate" && outer.iteration) {
      targets.push(...outer.iteration.graph.nodes.map((node) => ({ node, region: outer })));
    }
    return targets.flatMap(({ node, region }) => getCanvasBatchBindableFields(node).map((field) => ({
      node, region, field,
      binding: {
        nodeId: outer.id,
        ...(region ? { innerNodeId: node.id } : {}),
        fieldKey: field.key,
      } satisfies CanvasScheduleParameterBinding,
    })));
  });
}

export function getCanvasBatchBindableFields(node: Pick<CanvasNode, "type" | "version">): CanvasBatchBindableField[] {
  const definition = getCanvasNodeDefinition(node.type, node.version);
  if (!definition) return [];
  if (node.type === "input.content-collection") {
    return [{ key: "sourceLink", label: "采集链接 / 飞书编号", parameterTypes: ["text"], adapter: "config-value" }];
  }
  if (node.type === "input.video-loader") {
    return [{ key: "videos", label: "视频队列", parameterTypes: ["video"], adapter: "video-input" }];
  }
  if (node.type === "input.local-directory") {
    return [{ key: "groupId", label: "目录媒体组", parameterTypes: ["directory-group"], adapter: "directory-group-input" }];
  }
  if (node.type === "input.content-pool") {
    return [{ key: "sourceItemId", label: "内容池素材", parameterTypes: ["content-pool"], adapter: "content-pool-input" }];
  }
  if (node.type === "input.competitor-workbook") {
    return [
      { key: "rowTitle", label: "竞品标题", parameterTypes: ["text"], adapter: "config-value" },
      { key: "rowBody", label: "竞品正文", parameterTypes: ["text"], adapter: "config-value" },
      { key: "cardText", label: "参数卡片", parameterTypes: ["text"], adapter: "config-value" },
    ];
  }
  return definition.fields.flatMap((field): CanvasBatchBindableField[] => {
    if (node.type === "input.source-video" && field.key === "sourceUrl") {
      return [{ key: field.key, label: field.label, parameterTypes: ["source-video"], adapter: "source-video-input" }];
    }
    if (node.type === "input.library-images" && field.key === "assetIds") {
      return [{ key: field.key, label: field.label, parameterTypes: ["image", "image-group"], adapter: "image-input" }];
    }
    if (node.type === "input.images" && field.key === "urls") {
      return [{ key: field.key, label: field.label, parameterTypes: ["image", "image-group"], adapter: "image-input" }];
    }
    if (node.type === "input.copy-library" && field.key === "entryId") {
      return [{ key: field.key, label: field.label, parameterTypes: ["copy"], adapter: "copy-input" }];
    }
    if (field.kind === "text" || field.kind === "textarea") {
      return [{ key: field.key, label: field.label, parameterTypes: ["text"], adapter: "config-value" }];
    }
    if (field.kind === "number") {
      return [{ key: field.key, label: field.label, parameterTypes: ["number"], adapter: "config-value" }];
    }
    if (field.kind === "boolean") {
      return [{ key: field.key, label: field.label, parameterTypes: ["boolean"], adapter: "config-value" }];
    }
    if (field.kind === "select") {
      return [{ key: field.key, label: field.label, parameterTypes: ["enum"], adapter: "config-value" }];
    }
    return [];
  });
}

export function createCanvasNode(type: CanvasNodeType, id: string, position: { x: number; y: number }): CanvasNode {
  const definition = getCanvasNodeDefinition(type);
  if (!definition) throw new Error(`Unknown canvas node type: ${type}`);
  return {
    id,
    type,
    version: definition.version,
    position,
    config: structuredClone(definition.defaultConfig),
    executionMode: "enabled",
    ...(type === "utility.image-iterate" ? { iteration: createCanvasIterationDefinition() } : {}),
  };
}

export function getCanvasNodeExecutionMode(node: Pick<CanvasNode, "executionMode">): CanvasNodeExecutionMode {
  return node.executionMode === "bypass" || node.executionMode === "disabled" ? node.executionMode : "enabled";
}

export function validateCanvasNodeConfig(type: CanvasNodeType, config: CanvasNodeConfig, version?: number) {
  const definition = getCanvasNodeDefinition(type, version);
  if (!definition) return [`Unknown canvas node type: ${type}`];
  const errors: string[] = [];
  if (type === "utility.reference-match") errors.push(...validateReferenceMatchConfig(config));
  if (type === "utility.switch-any" && parseCanvasSwitchIndex(config.index) === undefined) errors.push("Switch Any: index 必须是有效的非负十进制整数。");
  if (type === "model.qwen-image") {
    if (!String(config.endpoint || "").trim()) errors.push("Qwen: 请在节点中填写请求地址。");
    if (!Number.isInteger(config.count)) errors.push("Qwen: 图片数量必须为整数。");
  }
  if (type === "model.wonder-image") {
    try {
      validateWonderEndpoint(config.endpoint);
      if (normalizeUrlList(config.referenceUrls).length > WONDER_IMAGE_MAX_REFERENCES) throw new Error("Wonder Image: 节点内最多上传 9 张参考图。");
      buildWonderImageRequest({
        prompt: "Canvas validation", model: String(config.model || ""), mediaIds: [],
        count: Number(config.count), resolution: String(config.resolution || ""), aspectRatio: String(config.aspectRatio || ""),
      });
    } catch (error) { errors.push(error instanceof Error ? error.message : "Wonder Image: 配置无效。"); }
  }
  if (type === "model.gpt-image" || type === "model.gpt-image-each") {
    try {
      if (config.model !== undefined) normalizeImageModel(config.model);
      if (config.toApisRequestFormat !== undefined) normalizeToApisRequestFormat(config.toApisRequestFormat);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Invalid image configuration");
    }
  }
  if (type === "utility.image-iterate") {
    if (!Number.isInteger(config.concurrency) || Number(config.concurrency) < 1 || Number(config.concurrency) > 20) errors.push("Image iteration concurrency must be an integer from 1 to 20.");
    if (config.failurePolicy !== "all" && config.failurePolicy !== "at-least-one") errors.push("Image iteration failure policy must be all or at-least-one.");
  }
  for (const field of definition.fields) {
    if (type === "utility.text-split" && field.key === "delimiterIndex" && config.mode !== "delimiter") continue;
    const value = config[field.key];
    if (field.kind === "number") {
      const number = Number(value);
      if (!Number.isFinite(number)) errors.push(`${definition.label}: ${field.label} must be a number.`);
      if (field.min !== undefined && number < field.min) errors.push(`${definition.label}: ${field.label} must be at least ${field.min}.`);
      if (field.max !== undefined && number > field.max) errors.push(`${definition.label}: ${field.label} must be at most ${field.max}.`);
    }
    if (field.kind === "select" && value !== undefined && !field.options?.some((option) => option.value === value)) {
      errors.push(`${definition.label}: ${field.label} is invalid.`);
    }
    if (field.kind === "url-list" && value !== undefined && !Array.isArray(value)) {
      errors.push(`${definition.label}: ${field.label} must be a URL list.`);
    }
    if (field.kind === "boolean" && typeof value !== "boolean"
      && !(type === "input.content-collection" && field.key === "automaticTagging" && value === undefined)
      && !(type === "compose.social-post" && field.key === "requireReview" && value === undefined)) {
      errors.push(`${definition.label}: ${field.label} must be a boolean.`);
    }
  }
  if (type === "input.text" && !String(config.text || "").trim()) errors.push("文字节点内容不能为空。");
  if (type === "input.local-directory") {
    if (!String(config.path || "").trim()) errors.push("本地目录路径不能为空。");
    if (!String(config.snapshotId || "").trim()) errors.push("本地目录需要先扫描并创建快照。");
    if (!String(config.groupId || "").trim()) errors.push("本地目录需要选择媒体组。");
  }
  if (type === "utility.image-slideshow") {
    const duration = Number(config.duration || 0);
    if (!Number.isFinite(duration) || duration < 1 || duration > 600) errors.push("图片合成视频时长必须在 1-600 秒之间。");
  }
  if ((type === "input.images" || type === "input.videos") && !normalizeUrlList(config.urls).length) {
    errors.push(`${definition.label}至少需要一个 URL。`);
  }
  if (type === "input.video-loader") errors.push(...validateCanvasVideoLoaderConfig(config));
  if (type === "input.content-collection") errors.push(...validateCanvasCollectionConfig(config));
  if (type === "input.source-video") {
    if (!String(config.sourceUrl || "").trim()) errors.push("源视频链接不能为空。");
    if (!String(config.projectName || "").trim()) errors.push("源视频内容池项目不能为空。");
    if (!isCanvasSourceVideoSnapshotCurrent(config)) errors.push("源视频尚未解析，或冻结快照已失效。");
  }
  if (type === "model.gpt-text" && !String(config.instruction || "").trim()) errors.push("GPT 文本节点指令不能为空。");
  if (type === "input.content-pool") {
    if (!String(config.sourceItemId || "").trim()) errors.push("Content-pool input requires a selected source item.");
    const hasSnapshot = [config.snapshotTitle, config.snapshotBody, config.snapshotSourceUrl].some((value) => String(value || "").trim())
      || normalizeUrlList(config.snapshotImageUrls).length
      || normalizeUrlList(config.snapshotVideoUrls).length;
    if (!hasSnapshot) errors.push("Content-pool input snapshot is empty.");
  }
  if (type === "input.library-images") {
    const urls = normalizeUrlList(config.urls);
    if (!urls.length) errors.push("Library image input requires at least one selected image.");
    if (urls.length > 30) errors.push("Library image input accepts at most 30 images.");
  }
  if (type === "input.copy-library") {
    if (!String(config.entryId || "").trim()) errors.push("Copy-library input requires a selected entry.");
    if (!String(config.snapshotTitle || "").trim()) errors.push("Copy-library input title snapshot is empty.");
    if (!String(config.snapshotBody || "").trim()) errors.push("Copy-library input body snapshot is empty.");
    if (!String(config.snapshotAt || "").trim()) errors.push("Copy-library input snapshot time is missing.");
  }
  if (type === "utility.prompt-template" && config.preset === "custom" && !String(config.template || "").trim()) {
    errors.push("Custom prompt template cannot be empty.");
  }
  if (type === "utility.prompt-switch" && version === 1 && !["scene", "scene-modification", "scene-person"].includes(String(config.strategy || ""))) {
    errors.push("Prompt Switch strategy is invalid.");
  }
  if (type === "utility.prompt-switch" && version !== 1 && !["1", "2", "3"].includes(String(config.selectedInput || ""))) {
    errors.push("Prompt Switch selected input is invalid.");
  }
  if (type === "utility.text-split" && config.mode === "delimiter" && !String(config.delimiter || "")) {
    errors.push("Text split delimiter cannot be empty.");
  }
  if (type === "utility.text-split" && version === 2 && config.mode === "delimiter") {
    const delimiterIndex = Number(config.delimiterIndex);
    if (!Number.isInteger(delimiterIndex) || delimiterIndex < 1) errors.push("Text split delimiter index must be a positive integer.");
  }
  if (type === "utility.image-select") {
    try { parseCanvasImageSelection(config.indices); } catch (error) { errors.push(error instanceof Error ? error.message : "Image selection is invalid."); }
  }
  if (type === "utility.image-transform") {
    try { resolveCanvasImageDimensions(config); } catch (error) { errors.push(error instanceof Error ? error.message : "Image transform dimensions are invalid."); }
  }
  if (type === "utility.video-frames") {
    try { parseCanvasVideoTimestamps(config); } catch (error) { errors.push(error instanceof Error ? error.message : "Video frame settings are invalid."); }
  }
  if (type === "utility.media-mask") errors.push(...validateCanvasMediaMaskConfig(config.mask));
  if (type === "utility.image-process") errors.push(...validateImageProcessConfig(config));
  if (type === "utility.layer-compose") errors.push(...validateLayerComposeConfig(config.composition));
  if (type === "input.competitor-workbook") {
    const snapshot = config.snapshot;
    const hasSnapshot = Boolean(snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) && "rows" in snapshot);
    const hasInjectedValues = [config.rowTitle, config.rowBody, config.cardText].some((value) => String(value || "").trim());
    if (!hasSnapshot && !hasInjectedValues) errors.push("Competitor workbook input requires a frozen test row or batch values.");
  }
  if (type === "utility.video-subtitles") {
    errors.push(...validateCanvasSubtitleStyle(config));
    if (config.revisionSnapshot !== undefined && !decodeCanvasSubtitleRevisionSnapshot(config.revisionSnapshot)) errors.push("Subtitle revision snapshot is invalid.");
  }
  if (type === "utility.save-images") {
    const prefixError = validateCanvasImageFilenamePrefix(config.filenamePrefix);
    if (prefixError) errors.push(prefixError);
    const folderError = validateCanvasImageOutputFolder(config.outputFolder);
    if (folderError) errors.push(folderError);
  }
  if (type === "publish.feishu" && version !== 1) {
    try { normalizeFeishuPublishMode(config.publishMode); } catch (error) { errors.push(error instanceof Error ? error.message : "Feishu publish mode is invalid."); }
  }
  if ((type === "model.gpt-image" || type === "model.gpt-image-each") && config.background === "transparent" && config.outputFormat === "jpeg") {
    errors.push("透明背景不支持 JPEG，请使用 PNG。");
  }
  if (type === "model.gpt-image" && definition.version === 2) {
    const referenceUrls = normalizeUrlList(config.referenceUrls);
    if (referenceUrls.length > 16) errors.push("GPT-Image-2 direct reference images cannot exceed 16.");
    if (config.outputFormat === "jpeg") {
      const compression = Number(config.outputCompression);
      if (!Number.isInteger(compression) || compression < 0 || compression > 100) errors.push("GPT-Image-2 JPEG compression must be an integer from 0 to 100.");
    }
  }
  if (type === "model.seedance") {
    errors.push(...validateSeedanceReferenceConfig(config));
    if (config.complianceRisk === "high") errors.push("Seedance 高合规风险任务禁止提交。");
  }
  if (type === "model.gpt-image-each") {
    const concurrency = Number(config.concurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 20) {
      errors.push("逐图 GPT 重构并发数必须是 1 到 20 的整数。");
    }
    if (config.outputFormat === "jpeg") {
      const compression = Number(config.outputCompression);
      if (!Number.isInteger(compression) || compression < 0 || compression > 100) errors.push("逐图 GPT 重构 JPEG 压缩必须是 0 到 100 的整数。");
    }
  }
  return errors;
}

export function upgradeCanvasNode(node: CanvasNode): CanvasNode {
  if (node.type === "utility.image-iterate" && node.iteration) {
    return { ...structuredClone(node), executionMode: getCanvasNodeExecutionMode(node), iteration: { ...structuredClone(node.iteration), graph: upgradeCanvasGraph(node.iteration.graph) } };
  }
  if (node.type === "compose.social-post") {
    const definition = getCanvasNodeDefinition(node.type);
    return {
      ...structuredClone(node),
      executionMode: getCanvasNodeExecutionMode(node),
      config: { ...definition?.defaultConfig, ...structuredClone(node.config) },
    };
  }
  if (node.type === "model.gpt-image-each" && node.version === 1) {
    return {
      ...structuredClone(node),
      version: 2,
      executionMode: getCanvasNodeExecutionMode(node),
      config: { ...gptImageEachV2Definition.defaultConfig, ...structuredClone(node.config) },
    };
  }
  if (node.type === "publish.feishu" && node.version === 1) {
    return {
      ...structuredClone(node),
      version: 2,
      executionMode: getCanvasNodeExecutionMode(node),
      config: { ...structuredClone(node.config), publishMode: "full" },
    };
  }
  if (node.type === "utility.prompt-switch" && node.version === 1) {
    const selectedInput = node.config.strategy === "scene-modification" ? "2" : node.config.strategy === "scene-person" ? "3" : "1";
    return {
      ...structuredClone(node),
      version: 2,
      executionMode: getCanvasNodeExecutionMode(node),
      config: { ...promptSwitchV2Definition.defaultConfig, selectedInput },
    };
  }
  if (node.type === "utility.text-split" && node.version === 1) {
    return {
      ...structuredClone(node),
      version: 2,
      executionMode: getCanvasNodeExecutionMode(node),
      config: {
        ...textSplitV2Definition.defaultConfig,
        ...structuredClone(node.config),
        delimiterIndex: 1,
      },
    };
  }
  if (node.type !== "model.gpt-image" || node.version !== 1) {
    return { ...structuredClone(node), executionMode: getCanvasNodeExecutionMode(node) };
  }
  const dimensions = legacyGptImageSize(String(node.config.size || "1024x1024"));
  return {
    ...structuredClone(node),
    version: 2,
    executionMode: getCanvasNodeExecutionMode(node),
    config: {
      ...gptImageV2Definition.defaultConfig,
      ...(node.config.model !== undefined ? { model: node.config.model } : {}),
      ...(node.config.toApisRequestFormat !== undefined ? { toApisRequestFormat: node.config.toApisRequestFormat } : {}),
      count: Math.min(10, Math.max(1, Number(node.config.count || 1))),
      quality: node.config.quality === "low" || node.config.quality === "high" || node.config.quality === "xhigh" || node.config.quality === "max" ? node.config.quality : "medium",
      ratio: dimensions.ratio,
      resolution: dimensions.resolution,
    },
  };
}

export function upgradeCanvasGraph(graph: CanvasGraph): CanvasGraph {
  const cloned = structuredClone(graph);
  const legacySwitchIds = new Set(cloned.nodes
    .filter((node) => node.type === "utility.prompt-switch" && node.version === 1)
    .map((node) => node.id));
  const legacyPorts: Record<string, string> = {
    scene: "input1",
    sceneModification: "input2",
    scenePerson: "input3",
  };
  return {
    ...cloned,
    nodes: cloned.nodes.map(upgradeCanvasNode),
    edges: cloned.edges.map((edge) => legacySwitchIds.has(edge.target)
      ? { ...edge, targetPort: legacyPorts[edge.targetPort] || edge.targetPort }
      : edge),
  };
}

function legacyGptImageSize(size: string) {
  const mapped: Record<string, { ratio: string; resolution: "1k" | "2k" | "4k" }> = {
    "1024x1024": { ratio: "1:1", resolution: "1k" },
    "1024x1536": { ratio: "2:3", resolution: "1k" },
    "1536x1024": { ratio: "3:2", resolution: "1k" },
    "2048x2048": { ratio: "1:1", resolution: "2k" },
    "2048x1152": { ratio: "16:9", resolution: "2k" },
    "1152x2048": { ratio: "9:16", resolution: "2k" },
    "3840x2160": { ratio: "16:9", resolution: "4k" },
    "2160x3840": { ratio: "9:16", resolution: "4k" },
  };
  return mapped[size] || { ratio: "1:1", resolution: "1k" as const };
}

export function normalizeUrlList(value: CanvasNodeConfig[string]) {
  const values = Array.isArray(value) ? value : typeof value === "string" ? value.split(/\r?\n/) : [];
  return Array.from(new Set(values.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)));
}

function promptPresetLabel(value: string) {
  return ({ custom: "自定义", title: "标题生成", body: "正文改写", image_prompt: "图片提示词", video_storyboard: "视频分镜" } as Record<string, string>)[value] || value;
}

function visionPresetLabel(value: string) {
  return ({ describe: "图片描述", selling_points: "卖点提取", composition: "构图分析", ocr: "OCR 识别", image_prompt: "图片提示词" } as Record<string, string>)[value] || value;
}
