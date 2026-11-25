import asyncio
import json
import os
from urllib.parse import urlparse

from playwright.async_api import async_playwright, expect

from batch_create_browser_check import NOW, WORKFLOW, new_schedule, summary_result

BASE = os.environ.get("BROWSER_BASE_URL", "http://127.0.0.1:45678")
assert urlparse(BASE).hostname in ("127.0.0.1", "localhost") and urlparse(BASE).port != 3001


async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch()
        for width in (1440, 390):
            page = await browser.new_page(viewport={"width": width, "height": 960})
            task = new_schedule("repair-fixture")
            token = "a" * 64
            task.update(status="partial", totalMainTasks=1, totalChildTasks=28, imageRepair={"count": 5, "uncertainCount": 1, "token": token})
            task["definition"]["childResult"] = {"nodeId": "image", "outputPort": "images", "artifactKind": "images"}
            children = [{"id": f"image-{index}", "status": "completed" if index < 23 else "failed", "parameterValues": {},
                         "resultArtifacts": [], "createdAt": NOW, "updatedAt": NOW} for index in range(28)]
            children[23]["imageRequest"] = {"status": "uncertain", "reason": "timeout", "attempt": 1,
                "startedAt": "2026-11-20T06:20:00Z", "updatedAt": "2026-11-20T06:23:00Z", "requestId": "fixture-image-1"}
            children[23]["imageRepairable"] = True
            task["mainTasks"].append({"id": "group", "status": "partial", "parameterValues": {}, "childTasks": children,
                                      "mainRunId": "cover-run", "uncertainAggregateImageAttemptId": "cover-attempt",
                                      "aggregateImageRequest": {"status": "uncertain", "attempt": 1, "startedAt": NOW, "updatedAt": NOW,
                                          "phase": "request", "failure": "network", "errorCode": "ECONNRESET",
                                          "providerHost": "images.example.com", "clientRequestId": "cover-local-request"},
                                      "generatedPostId": "original-draft", "resultArtifacts": [], "createdAt": NOW, "updatedAt": NOW})
            actions = []

            async def handler(route):
                path = urlparse(route.request.url).path
                payload = {"favorite": None}
                if path == "/api/accounts/session":
                    payload = {"account": {"id": "owner", "role": "operator"}}
                elif path == "/api/canvas/workflows":
                    payload = {"workflows": [WORKFLOW]}
                elif path == "/api/canvas/schedules":
                    payload = summary_result([task], {}, route.request.url)
                elif path == "/api/canvas/schedules/repair-fixture":
                    if route.request.method == "PATCH":
                        action = route.request.post_data_json
                        actions.append(action)
                        task["status"] = "running"
                        if action["action"] == "retry-main":
                            task["mainTasks"][0].pop("uncertainAggregateImageAttemptId")
                        else:
                            task.pop("imageRepair", None)
                            for child in children[23:]:
                                if not action.get("childTaskId") or child["id"] == action["childTaskId"]:
                                    child["status"] = "queued"
                                    child.pop("imageRequest", None)
                    payload = {"schedule": task}
                await route.fulfill(status=200, content_type="application/json", body=json.dumps(payload))

            await page.route("**/api/**", handler)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            await page.goto(f"{BASE}/batch-create?scheduleId=repair-fixture")
            await page.wait_for_load_state("networkidle")
            assert not errors, errors
            results = page.locator(".batch-results")
            repair = results.get_by_role("button", name="补齐剩余 5 张")
            await expect(repair).to_be_visible()
            await expect(results.get_by_text("请求超时，结果待确认", exact=False)).to_be_visible()
            diagnostics = results.locator(".batch-result-group > small").filter(has_text="cover-local-request")
            await expect(diagnostics).to_contain_text("未记录响应头")
            await expect(diagnostics).to_contain_text("ECONNRESET")
            page.once("dialog", lambda dialog: dialog.dismiss())
            await repair.click()
            assert not actions
            cover = results.get_by_role("button", name="重试待确认首图")
            page.once("dialog", lambda dialog: dialog.dismiss())
            await cover.click()
            assert not actions
            page.once("dialog", lambda dialog: dialog.accept())
            await cover.click()
            await expect(cover).to_have_count(0)
            cover_action = actions.pop()
            assert cover_action["action"] == "retry-main" and cover_action["mainTaskId"] == "group"
            assert cover_action["imageAttemptId"] == "cover-attempt" and cover_action["confirmImageResubmit"] is True
            assert await results.get_by_role("link", name="查看审核草稿").get_attribute("href") == "/review?postId=original-draft"
            selected = results.get_by_role("button", name="重试此图片") if width == 1440 else repair
            page.once("dialog", lambda dialog: dialog.accept())
            await selected.click()
            await expect(repair).to_have_count(0)
            assert len(actions) == 1
            assert actions[0]["action"] == "repair-images" and actions[0]["confirmImageResubmit"] is True
            assert actions[0]["repairToken"] == token
            assert actions[0].get("childTaskId") == ("image-23" if width == 1440 else None)
            await expect(results.locator(".batch-result h4").filter(has_text="已完成")).to_have_count(23)
            await page.close()
        await browser.close()
    print("Batch repair confirmation, single request and retained results passed on desktop and mobile.")


asyncio.run(main())
