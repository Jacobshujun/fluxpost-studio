"""Intercepted browser checks for Canvas workflow search, bookmarks and guarded navigation."""
import asyncio
import os
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

from playwright.async_api import async_playwright, expect


BASE_URL = os.environ.get("BROWSER_BASE_URL", "http://127.0.0.1:45678")
BASE = urlparse(BASE_URL)
WORKFLOWS = "/api/canvas/workflows"


def workflow(workflow_id, name, order, template=False):
    stamp = (datetime(2026, 11, 27, tzinfo=timezone.utc) + timedelta(minutes=order)).isoformat()
    return {
        "id": workflow_id, "name": name, "isTemplate": template, "revision": 7, "updatedAt": stamp, "createdAt": stamp,
        "ownerUserId": "fixture", "ownerDisplayName": "Fixture",
        "graph": {"nodes": [], "edges": [], "viewport": {"x": 0, "y": 0, "zoom": 1}},
    }


class Fixture:
    def __init__(self):
        self.flows = {item["id"]: item for item in [
            workflow("alpha", "Alpha 中文", 100), workflow("beta", "Beta 模板", 90, True),
            workflow("gamma", "Gamma", 80), *[workflow(f"row-{index}", f"工作流 {index:02d}", index) for index in range(55)],
        ]}
        self.flows["alpha"]["graph"] = {
            "nodes": [
                {"id": "text-a", "type": "input.text", "version": 1, "position": {"x": 85, "y": 90}, "config": {"text": "fixture"}},
                {"id": "text-b", "type": "utility.text-concatenate", "version": 1, "position": {"x": 365, "y": 100}, "config": {}},
            ],
            "edges": [{"id": "edge-a", "source": "text-a", "target": "text-b", "sourcePort": "text", "targetPort": "text_a"}],
            "groups": [{"id": "group-a", "title": "Fixture group", "color": "#6366f1", "position": {"x": 40, "y": 45}, "size": {"width": 650, "height": 350}}],
            "viewport": {"x": 2, "y": 10, "zoom": 0.9},
        }
        self.favorites = set()
        self.calls = []
        self.detail_count = []
        self.patches = []
        self.favorite_fail = False
        self.favorite_gate = None
        self.failed_query = False
        self.failed_details = set()
        self.patch_error = 0
        self.patch_gate = None
        self.detail_gate = None
        self.delayed_detail_done = asyncio.Event()
        self.stale_started = asyncio.Event()
        self.stale_release = asyncio.Event()
        self.stale_done = asyncio.Event()
        self.errors = []

    async def route(self, route):
        request = route.request
        parsed = urlparse(request.url)
        path = parsed.path
        if parsed.netloc != BASE.netloc:
            self.errors.append(f"External request {parsed.hostname}")
            await route.abort()
            return
        if not path.startswith("/api/"):
            if path.startswith(("/media/", "/generated/")):
                await route.abort()
            else:
                await route.continue_()
            return
        method = request.method
        params = parse_qs(parsed.query)
        self.calls.append((method, path, params))
        if path == WORKFLOWS and method == "GET" and params.get("view") == ["summary"]:
            search = params.get("q", [""])[0].strip().lower()
            selected = params.get("filter", ["all"])[0]
            if self.failed_query:
                self.failed_query = False
                await route.fulfill(status=503, json={"error": "fixture query unavailable"})
                return
            rows = [value for value in self.flows.values() if search in value["name"].lower()
                    and (selected != "templates" or value["isTemplate"])
                    and (selected != "favorites" or value["id"] in self.favorites)]
            rows.sort(key=lambda item: item["id"])
            if params.get("sort") == ["name"]:
                rows.sort(key=lambda item: item["name"].lower())
            else:
                rows.sort(key=lambda item: item["updatedAt"], reverse=True)
            offset = int(params.get("offset", [0])[0])
            limit = int(params.get("limit", [50])[0])
            payload = {"total": len(rows), "workflows": [
                {key: item[key] for key in ("id", "name", "updatedAt", "isTemplate")} | {"isFavorite": item["id"] in self.favorites}
                for item in rows[offset:offset + limit]
            ]}
            if search == "alpha stale":
                self.stale_started.set()
                await self.stale_release.wait()
                try:
                    await route.fulfill(json=payload)
                except Exception:
                    if not request.failure:
                        raise
                finally:
                    self.stale_done.set()
                return
        elif path.startswith(f"{WORKFLOWS}/"):
            workflow_id = path.split("/")[4]
            if path.endswith("/favorite"):
                gate = self.favorite_gate
                if gate:
                    await gate.wait()
                if self.favorite_fail:
                    await route.fulfill(status=503, json={"error": "fixture favorite rejected"})
                    return
                if method == "PUT":
                    self.favorites.add(workflow_id)
                else:
                    self.favorites.discard(workflow_id)
                payload = {"isFavorite": workflow_id in self.favorites}
            elif method == "GET":
                self.detail_count.append(workflow_id)
                if self.detail_gate and workflow_id == self.detail_gate[0]:
                    gate = self.detail_gate[1]
                    await gate.wait()
                    try:
                        await route.fulfill(json={"workflow": self.flows[workflow_id]})
                    except Exception:
                        if not request.failure:
                            raise
                    finally:
                        self.delayed_detail_done.set()
                    return
                if workflow_id in self.failed_details or workflow_id not in self.flows:
                    await route.fulfill(status=404, json={"error": "fixture workflow missing"})
                    return
                payload = {"workflow": self.flows[workflow_id]}
            elif method == "PATCH":
                body = request.post_data_json
                self.patches.append((workflow_id, body))
                if self.patch_gate:
                    await self.patch_gate.wait()
                if self.patch_error:
                    await route.fulfill(status=self.patch_error, json={"error": "fixture save rejected"})
                    return
                self.flows[workflow_id].update(body | {"revision": body["revision"] + 1})
                payload = {"workflow": self.flows[workflow_id]}
            elif method == "DELETE":
                del self.flows[workflow_id]
                self.favorites.discard(workflow_id)
                payload = {"ok": True}
            else:
                raise AssertionError(f"Unexpected request {method} {path}")
        elif path == "/api/canvas/runs":
            payload = {"runs": [], "latestNodeAttempts": [], "latestSuccessfulNodeRuns": []}
        elif path.startswith("/api/") and method == "GET" and path != WORKFLOWS:
            payload = {}
        else:
            self.errors.append(f"Unexpected request {method} {path}")
            await route.abort()
            return
        await route.fulfill(json=payload)


async def check(browser, theme, width):
    fixture = Fixture()
    page = await browser.new_page(viewport={"width": width, "height": 900})
    page.on("pageerror", lambda error: fixture.errors.append(str(error)))
    await page.add_init_script(f"localStorage.setItem('fluxpost-theme', '{theme}')")
    await page.route("**/*", fixture.route)
    try:
        await page.goto(f"{BASE_URL}/canvas")
        name = page.get_by_role("textbox", name="画布名称")
        trigger = page.locator(".canvas-workflow-select")
        picker = page.get_by_role("dialog", name="选择工作流")
        search = picker.get_by_role("textbox", name="搜索工作流名称")
        await expect(name).to_have_value("Alpha 中文")
        await expect(page).to_have_url(re.compile(r"workflowId=alpha"))
        await expect(trigger).to_contain_text("Alpha 中文")
        await trigger.press("Enter")
        await expect(search).to_be_focused()
        await expect(picker.locator("li")).to_have_count(50)
        await expect(picker.locator('[aria-current="true"]')).to_contain_text("Alpha 中文")
        trigger_rect, panel_rect = await trigger.bounding_box(), await picker.bounding_box()
        assert panel_rect["x"] >= 0 and panel_rect["x"] + panel_rect["width"] <= width
        if width > 820:
            assert 0 <= panel_rect["y"] - trigger_rect["y"] - trigger_rect["height"] < 15
        else:
            assert panel_rect["y"] > 100
        await page.keyboard.press("Tab")
        await expect(picker.get_by_role("button", name="关闭工作流选择")).to_be_focused()
        await expect(page.locator(".canvas-quick-add")).to_have_count(0)
        await picker.get_by_role("button", name="加载更多").click()
        await expect(picker.locator("li")).to_have_count(58)
        pager_calls = [params for _, path, params in fixture.calls if path == WORKFLOWS]
        assert any(params.get("offset") == ["50"] for params in pager_calls)
        await picker.get_by_role("button", name="我的收藏", exact=True).click()
        await expect(picker.get_by_text("暂无收藏")).to_be_visible()
        await picker.get_by_role("button", name="模板", exact=True).click()
        await expect(picker.locator("li")).to_have_count(1)
        await picker.get_by_label("工作流排序").select_option("name")
        await search.fill("  BeTa  ")
        await expect(picker.locator("li")).to_have_count(1)
        await expect(picker.locator("li")).to_contain_text("Beta 模板")
        await page.keyboard.press("Escape")
        await expect(trigger).to_be_focused()
        await trigger.click()
        await expect(search).to_have_value("")
        await expect(picker.get_by_label("工作流排序")).to_have_value("name")
        await expect(picker.get_by_role("button", name="模板", exact=True)).to_have_attribute("aria-pressed", "true")
        await picker.get_by_role("button", name="全部", exact=True).click()
        await search.fill("alpha stale")
        await asyncio.wait_for(fixture.stale_started.wait(), 5)
        await search.fill("中文")
        await expect(picker.locator("li")).to_have_count(1)
        await expect(picker.locator("li")).to_contain_text("Alpha 中文")
        fixture.stale_release.set()
        await asyncio.wait_for(fixture.stale_done.wait(), 5)
        await expect(picker.locator("li")).to_contain_text("Alpha 中文")
        fixture.failed_query = True
        await search.fill("not present")
        await expect(picker.get_by_role("alert")).to_contain_text("fixture query unavailable")
        await picker.get_by_role("button", name="重试").click()
        await expect(picker.get_by_text("没有匹配的工作流")).to_be_visible()
        fixture.favorite_fail = True
        await search.fill("alpha")
        star = picker.get_by_role("button", name="收藏 Alpha 中文", exact=True)
        await star.click()
        await expect(picker.get_by_role("alert")).to_contain_text("fixture favorite rejected")
        await expect(star).to_have_attribute("aria-pressed", "false")
        fixture.favorite_fail = False
        fixture.favorite_gate = asyncio.Event()
        await star.click()
        await expect(star).to_have_attribute("aria-disabled", "true")
        await page.keyboard.press("Enter")
        fixture.favorite_gate.set()
        await expect(picker.get_by_role("button", name="取消收藏 Alpha 中文", exact=True)).to_have_attribute("aria-pressed", "true")
        assert sum(method == "PUT" for method, _, _ in fixture.calls) == 2
        await picker.get_by_role("button", name="我的收藏", exact=True).click()
        await picker.get_by_role("button", name="取消收藏 Alpha 中文", exact=True).click()
        await search.fill("")
        await expect(picker.get_by_text("暂无收藏")).to_be_visible()
        await picker.get_by_role("button", name="全部", exact=True).click()
        await search.fill("alpha")
        await expect(picker.locator("li")).to_have_count(1)
        await expect(picker.locator(".canvas-workflow-results")).to_have_attribute("aria-busy", "false")
        await expect(picker.locator("li")).to_contain_text("Alpha 中文")
        await search.press("Enter")
        await expect(picker).to_be_hidden()
        await expect(trigger).to_be_focused()
        await expect(name).to_have_value("Alpha 中文")
        assert fixture.detail_count == ["alpha"], fixture.detail_count
        assert not fixture.patches
        assert not fixture.errors, fixture.errors
        print(f"Canvas workflow picker {theme} {width} passed", flush=True)
    finally:
        fixture.stale_release.set()
        if fixture.favorite_gate:
            fixture.favorite_gate.set()
        await page.close()


async def navigation(browser):
    fixture = Fixture()
    page = await browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda error: fixture.errors.append(str(error)))
    await page.route("**/*", fixture.route)
    trigger = page.locator(".canvas-workflow-select")
    name = page.get_by_role("textbox", name="画布名称")
    picker = page.get_by_role("dialog", name="选择工作流")
    search = picker.get_by_role("textbox", name="搜索工作流名称")
    notice = page.locator(".canvas-message")

    async def switch_to(text):
        await trigger.click()
        await picker.locator(".canvas-workflow-row").filter(has_text=text).click()

    try:
        await page.goto(f"{BASE_URL}/canvas?workflowId=missing")
        await expect(notice).to_contain_text("fixture workflow missing")
        assert fixture.detail_count == ["missing"]
        await page.goto(f"{BASE_URL}/canvas?workflowId=row-0")
        await expect(name).to_have_value("工作流 00")
        assert fixture.detail_count == ["missing", "row-0"]
        await page.goto(f"{BASE_URL}/canvas?workflowId=alpha")
        await expect(name).to_have_value("Alpha 中文")
        node = page.locator('.react-flow__node[data-id="text-a"]')
        viewport = page.locator(".react-flow__viewport")
        group = page.locator(".canvas-group")
        edge = page.locator('.react-flow__edge[data-id="edge-a"]')
        await expect(group).to_have_count(1)
        await expect(edge).to_have_count(1)
        original_position = await node.get_attribute("style")
        transform = await viewport.get_attribute("style")
        handle = await node.locator(".canvas-node-head strong").bounding_box()
        await page.mouse.move(handle["x"] + 20, handle["y"] + 7)
        await page.mouse.down()
        await page.mouse.move(handle["x"] + 65, handle["y"] + 39, steps=6)
        await page.mouse.up()
        moved_position = await node.get_attribute("style")
        assert moved_position != original_position
        await trigger.click()
        await search.fill("beta")
        await picker.get_by_role("button", name="收藏 Beta 模板", exact=True).click()
        await expect(picker.get_by_role("button", name="取消收藏 Beta 模板", exact=True)).to_be_visible()
        await page.keyboard.press("Escape")
        await expect(node).to_have_attribute("style", moved_position)
        await expect(viewport).to_have_attribute("style", transform)
        await expect(group).to_have_count(1)
        await expect(edge).to_have_count(1)
        await page.locator(".canvas-stage").click(position={"x": 750, "y": 450})
        await page.keyboard.press("Control+z")
        await expect(node).to_have_attribute("style", original_position)
        await expect(notice.locator(".is-dirty")).to_have_count(0)

        fixture.patch_gate = asyncio.Event()
        async with page.expect_request(lambda request: request.method == "PATCH" and urlparse(request.url).path == f"{WORKFLOWS}/alpha"):
            await name.fill("Alpha first")
        await name.fill("Alpha latest")
        await switch_to("Beta 模板")
        await expect(name).to_be_disabled()
        assert fixture.detail_count[-1] == "alpha"
        fixture.patch_gate.set()
        fixture.patch_gate = None
        await expect(name).to_have_value("Beta 模板")
        await expect(page).to_have_url(re.compile(r"workflowId=beta"))
        assert [body["name"] for _, body in fixture.patches[-2:]] == ["Alpha first", "Alpha latest"], fixture.patches
        assert fixture.patches[-1][1]["revision"] == fixture.patches[-2][1]["revision"] + 1
        assert fixture.detail_count.count("beta") == 1

        await name.fill("Beta before back")
        await page.go_back()
        await expect(name).to_have_value("Alpha latest")
        assert fixture.flows["beta"]["name"] == "Beta before back"
        await page.go_forward()
        await expect(name).to_have_value("Beta before back")
        assert fixture.detail_count.count("beta") == 2

        fixture.detail_gate = ("alpha", asyncio.Event())
        async with page.expect_request(lambda request: request.method == "GET" and urlparse(request.url).path == f"{WORKFLOWS}/alpha"):
            await page.go_back()
        await expect(name).to_be_disabled()
        await page.go_forward()
        await expect(name).to_be_enabled()
        fixture.detail_gate[1].set()
        await asyncio.wait_for(fixture.delayed_detail_done.wait(), 5)
        await expect(name).to_have_value("Beta before back")
        fixture.detail_gate = None

        fixture.patch_error = 409
        await name.fill("Beta conflict draft")
        await switch_to("Gamma")
        await expect(notice).to_contain_text("fixture save rejected")
        await expect(name).to_have_value("Beta conflict draft")
        await expect(notice.locator(".is-dirty")).to_have_count(1)
        await expect(page).to_have_url(re.compile(r"workflowId=beta"))
        assert "gamma" not in fixture.detail_count
        await page.go_back()
        await expect(notice).to_contain_text("fixture save rejected")
        await expect(page).to_have_url(re.compile(r"workflowId=beta"))
        await expect(name).to_have_value("Beta conflict draft")

        fixture.patch_error = 500
        await switch_to("Gamma")
        await expect(notice).to_contain_text("fixture save rejected")
        assert "gamma" not in fixture.detail_count
        fixture.patch_error = 0
        fixture.failed_details.add("gamma")
        await switch_to("Gamma")
        await expect(notice).to_contain_text("fixture workflow missing")
        await expect(name).to_have_value("Beta conflict draft")
        assert fixture.flows["beta"]["name"] == "Beta conflict draft"
        await expect(page).to_have_url(re.compile(r"workflowId=beta"))

        fixture.detail_gate = ("alpha", asyncio.Event())
        await switch_to("Alpha latest")
        await expect(name).to_be_disabled()
        await expect(trigger).to_have_attribute("aria-disabled", "true")
        await expect(name).to_have_value("Beta conflict draft")
        fixture.detail_gate[1].set()
        await expect(name).to_have_value("Alpha latest")
        page.on("dialog", lambda dialog: dialog.accept())
        await page.get_by_role("button", name="删除", exact=True).click()
        await expect(name).to_have_value("Beta conflict draft")
        fixture.flows = {"beta": fixture.flows["beta"]}
        await page.get_by_role("button", name="删除", exact=True).click()
        await expect(page.get_by_text("尚未创建画布")).to_be_visible()
        await expect(page).to_have_url(f"{BASE_URL}/canvas")
        await trigger.click()
        await expect(picker.get_by_text("暂无工作流")).to_be_visible()
        assert not fixture.errors, fixture.errors
        print("Canvas workflow guarded save, history, stale details, deletion and graph preservation passed", flush=True)
    finally:
        if fixture.patch_gate:
            fixture.patch_gate.set()
        if fixture.detail_gate:
            fixture.detail_gate[1].set()
        await page.close()


async def main():
    assert BASE.scheme == "http" and BASE.hostname in {"127.0.0.1", "localhost", "::1"} and BASE.port != 3001
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(channel="chrome", headless=True)
        for theme in ("professional", "editorial", "creator"):
            for width in (1440, 390):
                await check(browser, theme, width)
        await navigation(browser)
        await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
