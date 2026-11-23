import crypto from "node:crypto";
import { expect, test } from "@playwright/test";

const runOffset = 30 + crypto.randomInt(20_000);

function futureDate(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

test("用户可以查询会议室并完成预约", async ({ page }) => {
  const date = futureDate(runOffset);
  const uniqueTitle = `端到端评审 ${Date.now()}`;

  await page.goto("/");
  await expect(page.getByRole("heading", { name: /找一间刚刚好的/ })).toBeVisible();
  await expect(page.getByTestId("api-status")).toContainText("服务连接正常");

  await page.getByTestId("date-input").fill(date);
  await page.getByTestId("start-time").fill("10:00");
  await page.getByTestId("end-time").fill("11:00");
  await page.getByTestId("refresh-rooms").click();

  const room = page.getByTestId("room-card").filter({ hasText: "海棠厅" });
  await expect(room).toContainText("可预约");
  await room.getByRole("button", { name: "选择这间" }).click();

  await page.getByTestId("meeting-title").fill(uniqueTitle);
  await page.getByTestId("organizer").fill("自动测试");
  await page.getByTestId("submit-booking").click();

  await expect(page.getByTestId("toast")).toContainText("预约成功");
  await expect(page.getByTestId("reservation-list")).toContainText(uniqueTitle);
  await expect(room).toContainText("时段冲突");
});

test("API 拒绝同一会议室的重叠预约", async ({ request }) => {
  const date = futureDate(runOffset + 1);
  const first = {
    roomId: "xinghe",
    date,
    startTime: "14:00",
    endTime: "15:00",
    organizer: "接口测试",
    title: "季度复盘"
  };

  const created = await request.post("/api/reservations", { data: first });
  expect(created.status()).toBe(201);

  const conflict = await request.post("/api/reservations", {
    data: {
      ...first,
      startTime: "14:30",
      endTime: "15:30",
      title: "冲突会议"
    }
  });

  expect(conflict.status()).toBe(409);
  await expect(conflict.json()).resolves.toMatchObject({
    error: expect.stringContaining("已被预约")
  });
});
