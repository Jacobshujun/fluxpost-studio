"""AI reference matcher controls and evidence with isolated API/media fixtures."""
import asyncio
import base64
import copy
import json
import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.async_api import async_playwright, expect

BASE = os.environ.get("BROWSER_BASE_URL", "http://127.0.0.1:45678")
NOW = "2026-11-17T00:00:00.000Z"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")


def matcher(node_id, x=40):
    return dict(id=node_id, type="utility.reference-match", version=1, position=dict(x=x, y=80),
                config=dict(instruction="选择同车型方向盘", libraryCollectionId="cars", librarySmartFolderId="", includeDescendants=False, maxReferences=1))


async def check(browser, width, theme):
    page = await browser.new_page(viewport=dict(width=width, height=960 if width > 600 else 844))
    await page.add_init_script(f"localStorage.setItem('fluxpost-theme', '{theme}')")
    root = dict(id="root", type="input.iteration-item", version=1, position=dict(x=0, y=0), config={})
    region = dict(id="region", type="utility.image-iterate", version=1, position=dict(x=400, y=80),
                  config=dict(concurrency=1, failurePolicy="all"),
                  iteration=dict(schemaVersion=1, inputNodeId="root", graph=dict(nodes=[root, matcher("inner", 320)],
                      edges=[dict(id="inner-image", source="root", sourcePort="images", target="inner", targetPort="image")], viewport=dict(x=0, y=0, zoom=1)),
                      outputs=dict(images=dict(nodeId="inner", outputPort="images"))))
    workflow = dict(id="matcher", name="参考图匹配", revision=1, ownerUserId="fixture", isTemplate=False,
                    createdAt=NOW, updatedAt=NOW, graph=dict(nodes=[matcher("match"), region], edges=[], viewport=dict(x=0, y=0, zoom=0.8)))
    snapshot = dict(protocolVersion=1, fingerprint="fixture", brief=dict(subject="G6方向盘正面", requirements=["G6"], searchTerms=["方向盘"], rankingTerms=["G6"]),
                    candidates=[dict(id="second", name="方向盘正面.jpg", url=BASE + "/media/reference.png", sha256="fixture", updatedAt=NOW, description="正面")],
                    selection=dict(ids=["second"], reason="正面角度更接近"), updatedAt=NOW)
    node_run = dict(id="attempt", runId="old-run", nodeId="match", nodeType="utility.reference-match", attempt=1, status="completed", inputs={},
                    outputs=dict(images=dict(kind="images", items=[dict(url=BASE + "/media/reference.png", name="方向盘正面.jpg")]),
                                 report=dict(kind="text", value="正面角度更接近")), internalMetadata=dict(referenceMatch=snapshot), createdAt=NOW, updatedAt=NOW)
    latest = dict(runId="old-run", workflowRevision=1, runCreatedAt=NOW, nodeVersion=1, nodeConfig=copy.deepcopy(workflow["graph"]["nodes"][0]["config"]), nodeRun=node_run)
    flags = dict(fail=False, empty=False)
    errors, violations, mutations = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    async def intercept(route):
        nonlocal workflow
        req = route.request
        url = urlparse(req.url)
        if url.netloc != urlparse(BASE).netloc:
            violations.append(req.url)
            await route.abort()
            return
        if url.path == "/media/reference.png":
            await route.fulfill(body=PNG, content_type="image/png")
            return
        if not url.path.startswith("/api/"):
            await route.continue_()
            return
        data = {}
        if url.path == "/api/canvas/workflows":
            data = dict(workflows=[workflow])
        elif url.path == "/api/canvas/workflows/matcher":
            if req.method == "PATCH":
                mutations.append(url.path)
                workflow = {**workflow, **copy.deepcopy(req.post_data_json), "revision": workflow["revision"] + 1}
            data = dict(workflow=workflow)
        elif url.path == "/api/canvas/runs":
            data = dict(runs=[], latestNodeAttempts=[latest], latestSuccessfulNodeRuns=[latest])
        elif url.path == "/api/canvas/schedules":
            data = dict(schedules=[])
        elif url.path == "/api/library/navigation":
            if flags["fail"]:
                await route.fulfill(status=500, json=dict(error="fixture navigation failure"))
                return
            data = dict(collections=[] if flags["empty"] else [dict(id="cars", name="车型", relativePath="素材/车型"), dict(id="scenes", name="场景", relativePath="素材/场景")],
                        smartFolders=[] if flags["empty"] else [dict(id="steering", name="方向盘精选")], counts=dict(all=20, uncategorized=0, favorites=0))
        if req.method != "GET" and not (req.method == "PATCH" and url.path == "/api/canvas/workflows/matcher"):
            violations.append(f"{req.method} {url.path}")
        await route.fulfill(json=data)

    await page.route("**/*", intercept)
    await page.goto(BASE + "/canvas?workflowId=matcher", wait_until="networkidle")

    async def open_match():
        await page.locator('.react-flow__node[data-id="match"]').evaluate("el => el.dispatchEvent(new MouseEvent('click', {bubbles:true}))")
        inspector = page.locator(".canvas-inspector-active")
        await expect(inspector).to_be_visible()
        await expect(inspector.get_by_label("图库范围", exact=True)).to_be_enabled()
        return inspector

    async def saved():
        await page.wait_for_function("!document.querySelector('.canvas-message .is-dirty')")

    inspector = await open_match()
    scope = inspector.get_by_label("图库范围", exact=True)
    await expect(scope).to_have_value("collection:cars")
    await expect(scope.locator('option[value="collection:cars"]')).to_have_text("素材/车型")
    await expect(inspector.get_by_label("包含子集合")).not_to_be_checked()
    await inspector.get_by_label("最多参考图").fill("3")
    instruction = inspector.get_by_label("匹配要求", exact=True)
    await instruction.fill("寻找公园里的双人场景")
    await instruction.press("End")
    await instruction.press("Enter")
    await instruction.press_sequentially("same angle", delay=15)
    await expect(instruction).to_have_value("寻找公园里的双人场景\nsame angle")
    await instruction.blur()
    await scope.select_option("smart:steering")
    await expect(inspector.get_by_label("包含子集合")).to_have_count(0)
    await saved()
    config = workflow["graph"]["nodes"][0]["config"]
    assert config["librarySmartFolderId"] == "steering" and config["libraryCollectionId"] == "" and config["maxReferences"] == 3
    await page.reload(wait_until="networkidle")
    inspector = await open_match()
    await expect(inspector.get_by_label("图库范围", exact=True)).to_have_value("smart:steering")
    await expect(inspector.get_by_label("匹配要求", exact=True)).to_have_value("寻找公园里的双人场景\nsame angle")
    await inspector.get_by_label("图库范围", exact=True).select_option("collection:scenes")
    await expect(inspector.get_by_label("包含子集合")).not_to_be_checked()
    flags["fail"] = True
    await inspector.get_by_role("button", name="重新加载图库范围").click()
    await expect(inspector.get_by_role("alert")).to_contain_text("fixture navigation failure")
    await expect(inspector.get_by_label("图库范围", exact=True)).to_have_value("collection:scenes")
    flags["fail"] = False
    await inspector.get_by_role("button", name="重新加载图库范围").click()
    await expect(inspector.get_by_label("图库范围", exact=True)).to_be_enabled()
    await expect(inspector.get_by_role("alert")).to_have_count(0)
    await saved()

    details = page.locator('.react-flow__node[data-id="match"] details').filter(has=page.locator("summary", has_text="匹配依据"))
    await details.locator("summary").click(force=True)
    await expect(details).to_contain_text("正面角度更接近")
    await expect(details).to_contain_text("方向盘正面.jpg")
    assert await details.locator("p").evaluate("el => getComputedStyle(el).webkitLineClamp") == "none", "expanded evidence must show the complete reason instead of a four-line clamp"
    if width > 600:
        async with page.expect_download() as download_info:
            await page.get_by_role("button", name="导出工作流", exact=True).click()
        download = await download_info.value
        exported = json.loads(Path(await download.path()).read_text(encoding="utf-8"))
        assert exported["graph"]["nodes"][0]["config"]["libraryCollectionId"] == "scenes"

    await page.locator('.react-flow__node[data-id="region"]').evaluate("el => el.dispatchEvent(new MouseEvent('click', {bubbles:true}))")
    await page.get_by_role("button", name="编辑逐图区域", exact=True).click()
    dialog = page.get_by_role("dialog", name="逐图区域编辑器")
    await expect(dialog.get_by_label("内层节点库").locator('option[value="utility.reference-match"]')).to_have_count(1)
    await dialog.get_by_label("编辑内层节点").select_option("inner")
    await expect(dialog.get_by_label("图库范围", exact=True)).to_have_value("collection:cars")
    await dialog.get_by_label("图库范围", exact=True).select_option("smart:steering")
    await dialog.get_by_label("最多参考图").fill("2")
    await dialog.get_by_role("button", name="返回外层画布", exact=True).click()
    await saved()
    inner = workflow["graph"]["nodes"][1]["iteration"]["graph"]["nodes"][1]["config"]
    assert inner["librarySmartFolderId"] == "steering" and inner["maxReferences"] == 2
    assert workflow["graph"]["nodes"][0]["config"]["libraryCollectionId"] == "scenes", "inner/outer node settings must stay isolated"
    inspector = await open_match()
    flags["empty"] = True
    await inspector.get_by_role("button", name="重新加载图库范围").click()
    await expect(inspector.get_by_text("暂无可用范围", exact=False)).to_be_visible()
    await expect(inspector.get_by_label("图库范围", exact=True)).to_have_value("collection:scenes")
    flags["empty"] = False
    await inspector.get_by_role("button", name="重新加载图库范围").click()
    await expect(inspector.get_by_label("图库范围", exact=True)).to_be_enabled()
    assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "document overflow"
    output = Path("test-artifacts/canvas-reference-match")
    output.mkdir(parents=True, exist_ok=True)
    await page.screenshot(path=str(output / f"{theme}-{width}.png"), full_page=True)
    assert mutations
    assert not errors, errors
    assert not violations, violations
    print(f"PASS reference matcher browser: {theme} {width}", flush=True)
    await page.close()


async def main():
    parsed = urlparse(BASE)
    assert parsed.hostname in ("127.0.0.1", "localhost") and parsed.port not in (None, 3001), "Isolated worker-disabled loopback only"
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(channel="chrome", headless=True)
        try:
            for theme in ("professional", "editorial", "creator"):
                for width in (1440, 390):
                    await check(browser, width, theme)
        finally:
            await browser.close()


asyncio.run(main())
