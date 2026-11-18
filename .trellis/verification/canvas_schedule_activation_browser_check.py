"""Task activation UI acceptance with intercepted APIs/media and no runtime writes."""
import asyncio
import base64
import copy
import json
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.async_api import async_playwright, expect
from batch_create_browser_check import NOW, new_schedule, summary_result

BASE = os.environ.get("BROWSER_BASE_URL", "http://127.0.0.1:45678")
assert urlparse(BASE).hostname in ["127.0.0.1", "localhost"] and urlparse(BASE).port != 3001
PIXEL = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQWQAAAAASUVORK5CYII=")


def fixture():
    workflow = {"id": "workflow", "name": "参考图工作流", "revision": 1, "ownerUserId": "owner", "ownerDisplayName": "测试", "createdAt": NOW, "updatedAt": NOW,
                "graph": {"viewport": {"x": 0, "y": 0, "zoom": 1}, "nodes": [
                    {"id": "prompt", "type": "input.text", "version": 1, "position": {"x": 0, "y": 0}, "config": {"text": "原始提示词"}, "label": "提示词"},
                    {"id": "pictures", "type": "input.images", "version": 1, "position": {"x": 0, "y": 170}, "config": {"urls": ["/a.png", "/b.png", "/c.png"]}, "label": "参考图输入"},
                    {"id": "extra", "type": "input.images", "version": 1, "position": {"x": 0, "y": 350}, "config": {"urls": ["/extra.png"]}, "label": "独立参考图"},
                    {"id": "model", "type": "model.gpt-image", "version": 2, "position": {"x": 360, "y": 0}, "config": {"referenceUrls": [], "ratio": "1:1", "resolution": "1k", "quality": "medium", "count": 1, "background": "auto", "outputFormat": "png", "outputCompression": 100}, "label": "GPT-Image-2"},
                ], "edges": [
                    {"id": "prompt-edge", "source": "prompt", "sourcePort": "text", "target": "model", "targetPort": "prompt"},
                    {"id": "pictures-edge", "source": "pictures", "sourcePort": "images", "target": "model", "targetPort": "image_1"},
                    {"id": "extra-edge", "source": "extra", "sourcePort": "images", "target": "model", "targetPort": "image_2"},
                ]}}
    task = new_schedule()
    task["name"] = "复用参考图任务"
    task["definition"].update(childResult={"nodeId": "model", "outputPort": "images", "artifactKind": "images"}, parameters=[
        {"id": "prompt-param", "name": "提示词参数", "scope": "main", "valueType": "text", "expansion": "each", "source": {"mode": "manual-list", "values": ["第一组", "第二组"]}, "binding": {"nodeId": "prompt", "fieldKey": "text"}},
        {"id": "images-param", "name": "参考图参数", "scope": "child", "valueType": "image-group", "expansion": "fixed", "source": {"mode": "library-filter", "filter": {"mode": "manual", "assetIds": ["a", "b", "c"], "search": "", "tags": []}}, "binding": {"nodeId": "pictures", "fieldKey": "urls"}},
        {"id": "count-param", "name": "图片数量", "scope": "child", "valueType": "number", "expansion": "fixed", "source": {"mode": "fixed", "values": [2]}, "binding": {"nodeId": "model", "fieldKey": "count"}},
    ])
    return workflow, task


async def check(browser, theme, width):
    workflow, task = fixture()
    original = copy.deepcopy(workflow)
    tasks = {"task": task}
    requests, errors = [], []
    page = await browser.new_page(viewport={"width": width, "height": 1000})
    await page.add_init_script(f"localStorage.setItem('fluxpost-theme', '{theme}')")
    page.on("pageerror", lambda error: errors.append(str(error)))
    conflict = False

    async def intercept(route):
        nonlocal conflict
        request = route.request
        parsed = urlparse(request.url)
        path = parsed.path
        if parsed.netloc != urlparse(BASE).netloc:
            await route.abort()
            return
        if path.endswith(".png") or "/thumbnail" in path:
            await route.fulfill(status=200, body=PIXEL, content_type="image/png")
            return
        if not path.startswith("/api/"):
            await route.continue_()
            return
        body = request.post_data_json if request.method in ["PATCH", "POST"] else None
        requests.append((request.method, path, copy.deepcopy(body)))
        if path == "/api/canvas/workflows":
            assert request.method == "GET", "Task view must never save the original workflow"
            payload = {"workflows": [workflow]}
        elif path == "/api/canvas/workflows/workflow":
            if request.method != "GET":
                assert "taskView=1" not in page.url, "Task controls must not enter workflow autosave"
                # The original Canvas may save viewport/layout; task activation must never change its configuration.
                assert [(item["id"], item["config"], item.get("executionMode")) for item in body["graph"]["nodes"]] == [(item["id"], item["config"], item.get("executionMode")) for item in workflow["graph"]["nodes"]]
                assert body["graph"]["edges"] == workflow["graph"]["edges"]
            payload = {"workflow": workflow}
        elif path == "/api/canvas/schedules":
            payload = summary_result(tasks.values(), {}, request.url, [workflow]) if "view=summary" in request.url else {"schedules": list(tasks.values())}
        elif path.endswith("/favorite"):
            payload = {"favorite": None}
        elif path.startswith("/api/canvas/schedules/"):
            current = tasks[path.split("/")[-1]]
            if request.method == "PATCH":
                if conflict:
                    await route.fulfill(status=409, json={"error": "任务已在其他页面更新，请重新加载。"})
                    return
                assert body["revision"] == current["revision"]
                if body["action"] == "save":
                    current.update(definition=copy.deepcopy(body["definition"]), name=body["name"], status="draft", previewRevision=None)
                    current["revision"] += 1
                elif body["action"] == "duplicate":
                    current = copy.deepcopy(current)
                    current.update(id="copy", status="draft", revision=1, previewRevision=None)
                    tasks["copy"] = current
                else:
                    raise AssertionError(f"Unexpected action {body['action']}")
            payload = {"schedule": current}
        elif path == "/api/library/assets":
            payload = {"assets": [], "total": 0}
        elif path == "/api/library/navigation":
            payload = {"collections": [], "smartFolders": []}
        elif path == "/api/canvas/runs":
            payload = {"runs": [], "latestSuccessfulNodeRuns": [], "latestNodeAttempts": []}
        else:
            payload = {}
        await route.fulfill(status=200, json=payload)

    await page.route("**/*", intercept)
    await page.goto(f"{BASE}/batch-create?scheduleId=task&workflowId=workflow", wait_until="networkidle")
    activation = page.get_by_role("region", name="本任务输入开关")
    await expect(activation).to_be_visible()
    row = activation.locator(".schedule-activation-row").filter(has=page.get_by_role("checkbox", name="启用输入 参考图参数", exact=True))
    await row.locator("summary").click()
    await row.get_by_role("checkbox", name="使用图片 b", exact=True).uncheck()
    await activation.get_by_role("checkbox", name="使用批量覆盖 图片数量", exact=True).uncheck()
    await expect(activation.get_by_text("沿用画布配置", exact=True)).to_be_visible()
    await page.get_by_role("button", name="保存草稿", exact=True).click()
    await expect(page.get_by_role("status")).to_contain_text("草稿已保存")
    assert task["definition"]["parameters"][1]["excludedImageKeys"] == ["id:b"]
    assert task["definition"]["parameters"][2]["enabled"] is False
    assert task["definition"]["parameters"][1]["source"]["filter"]["assetIds"] == ["a", "b", "c"]

    await page.goto(f"{BASE}/canvas?taskView=1&workflowId=workflow&scheduleId=task", wait_until="networkidle")
    await expect(page.get_by_text("当前任务配置 · 复用参考图任务", exact=True)).to_be_visible()
    await expect(page.get_by_text("启用 2/3 张图片", exact=True)).to_be_visible()
    contrast = await page.locator(".task-canvas-node").first.evaluate("""node => {
      const style = getComputedStyle(node);
      const luminance = color => color.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
      const foreground = luminance(style.color), background = luminance(style.backgroundColor);
      return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
    }""")
    assert contrast >= 4.5, f"Node text contrast must remain readable in {theme}: {contrast}"
    activation = page.get_by_role("region", name="本任务输入开关")
    await activation.get_by_text("参考图连接与画布内图片", exact=True).click()
    connection_row = activation.get_by_role("checkbox", name="使用参考图 GPT-Image-2 image_2", exact=True).locator("..").locator("..")
    await connection_row.get_by_role("checkbox", name="使用图片 1", exact=True).uncheck()
    await expect(page.get_by_text("image_2 · 本任务已关闭", exact=True)).to_be_visible()
    await expect(page.locator('[data-id="extra"] .task-canvas-node')).to_have_class(re.compile(r"\bis-off\b"))
    await connection_row.get_by_role("checkbox", name="使用图片 1", exact=True).check()
    await expect(page.get_by_text("image_2 · 本任务已关闭", exact=True)).to_have_count(0)
    await activation.get_by_role("checkbox", name="使用参考图 GPT-Image-2 image_2", exact=True).uncheck()
    await expect(page.get_by_text("image_2 · 本任务已关闭", exact=True)).to_be_visible()
    await expect(page.locator('[data-id="model"] .task-canvas-node')).not_to_have_class(re.compile(r"\bis-off\b"))
    await page.get_by_role("button", name="保存任务开关", exact=True).click()
    await expect(page.get_by_role("status")).to_contain_text("已保存")
    assert workflow == original
    await page.reload(wait_until="networkidle")
    activation = page.get_by_role("region", name="本任务输入开关")
    await activation.get_by_text("参考图连接与画布内图片", exact=True).click()
    await expect(activation.get_by_role("checkbox", name="使用参考图 GPT-Image-2 image_2", exact=True)).not_to_be_checked()
    await activation.get_by_role("checkbox", name="使用参考图 GPT-Image-2 image_2", exact=True).check()
    await activation.get_by_role("checkbox", name="允许纯文生图 GPT-Image-2", exact=True).check()
    conflict = True
    await page.get_by_role("button", name="保存任务开关", exact=True).click()
    await expect(page.locator('p[role="alert"]')).to_contain_text("其他页面更新")
    conflict = False
    await page.get_by_role("button", name="保存任务开关", exact=True).click()
    await expect(page.get_by_role("status")).to_contain_text("已保存")
    assert task["definition"]["allowTextOnlyNodeKeys"] == [json.dumps(["model", None], separators=(",", ":"))]
    assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")

    task["status"] = "completed"
    await page.reload(wait_until="networkidle")
    await expect(page.get_by_role("checkbox", name="启用输入 参考图参数", exact=True)).to_be_disabled()
    await page.get_by_role("button", name="复制后编辑", exact=True).click()
    await page.wait_for_url("**/canvas?**scheduleId=copy**")
    await expect(page.get_by_role("checkbox", name="启用输入 参考图参数", exact=True)).to_be_enabled()
    assert tasks["copy"]["definition"] == task["definition"]
    # The existing Canvas schedule center uses the same persisted controls.
    await page.goto(f"{BASE}/canvas?workflowId=workflow&panel=schedules&scheduleId=copy", wait_until="networkidle")
    center = page.get_by_role("dialog", name="Canvas 批量调度", exact=True)
    await expect(center).to_be_visible()
    center_toggle = center.get_by_role("checkbox", name="启用输入 参考图参数", exact=True)
    await center_toggle.uncheck()
    await page.wait_for_function("!document.querySelector('.canvas-schedule-toolbar')?.textContent.includes('保存中')")
    await expect(center_toggle).not_to_be_checked()
    assert tasks["copy"]["definition"]["parameters"][1]["enabled"] is False
    await center_toggle.check()
    await page.wait_for_function("!document.querySelector('.canvas-schedule-toolbar')?.textContent.includes('保存中')")
    assert tasks["copy"]["definition"]["parameters"][1]["enabled"] is True
    await center.get_by_role("button", name="查看本任务画布", exact=True).click()
    await page.wait_for_url("**taskView=1**")
    await expect(page.get_by_text("当前任务配置 · 复用参考图任务", exact=True)).to_be_visible()
    assert workflow == original
    assert not errors, errors
    artifact = Path("test-artifacts/batch-activation")
    artifact.mkdir(parents=True, exist_ok=True)
    await page.screenshot(path=str(artifact / f"{theme}-{width}.png"), full_page=True)
    await page.close()
    print(f"PASS activation {theme} {width}: wizard/Canvas center, image exclusion, inheritance, task canvas, save/reload, conflict, frozen copy and workflow isolation", flush=True)


async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(headless=True)
        for theme in ["professional", "editorial", "dark"]:
            for width in [1440, 390]:
                await check(browser, theme, width)
        await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
