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

test("用户可以取消预约并释放时段后重新预约", async ({ page, request }) => {
  const date = futureDate(runOffset + 2);
  const title = `取消流程评审 ${Date.now()}`;
  const rebookedTitle = `${title} 重新预约`;

  await page.goto("/");
  await expect(page.getByTestId("api-status")).toContainText("服务连接正常");

  // 1. 查询未来日期的空闲会议室
  await page.getByTestId("date-input").fill(date);
  await page.getByTestId("start-time").fill("10:00");
  await page.getByTestId("end-time").fill("11:00");
  await page.getByTestId("refresh-rooms").click();

  const room = page.getByTestId("room-card").filter({ hasText: "海棠厅" });
  await expect(room).toContainText("可预约");

  // 2. 创建一条唯一预约
  await room.getByRole("button", { name: "选择这间" }).click();
  await page.getByTestId("meeting-title").fill(title);
  await page.getByTestId("organizer").fill("自动测试");
  await page.getByTestId("submit-booking").click();
  await expect(page.getByTestId("toast")).toContainText("预约成功");

  // 3. 确认预约出现在当日列表
  const list = page.getByTestId("reservation-list");
  const row = list.locator("article").filter({ hasText: title });
  await expect(row).toBeVisible();
  await expect(room).toContainText("时段冲突");

  const createdList = await (await request.get(`/api/reservations?date=${date}`)).json();
  const created = createdList.reservations.find((item) => item.title === title);
  expect(created).toBeTruthy();
  expect(created.roomName).toBe("海棠厅");

  // 4. 点击取消预约，核对确认界面
  await row.getByRole("button", { name: `取消预约：${title}` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("cancel-dialog-meeting-title")).toHaveText(title);
  await expect(dialog.getByTestId("cancel-dialog-room")).toHaveText("海棠厅");
  await expect(dialog.getByTestId("cancel-dialog-slot")).toHaveText(`${date} 10:00–11:00`);

  // 5. 确认取消
  await dialog.getByRole("button", { name: "确认取消" }).click();
  await expect(page.getByTestId("toast")).toContainText("预约已取消");

  // 6. 预约从页面消失，接口列表不再返回
  await expect(list).not.toContainText(title);
  await expect(dialog).toBeHidden();
  const afterCancel = await (await request.get(`/api/reservations?date=${date}`)).json();
  expect(afterCancel.reservations.some((item) => item.id === created.id)).toBe(false);

  // 7. 原会议室和时段恢复可预约
  await expect(room).toContainText("可预约");
  const afterRooms = await (
    await request.get(`/api/rooms?date=${date}&startTime=10:00&endTime=11:00`)
  ).json();
  expect(afterRooms.rooms.find((item) => item.id === "haitang").available).toBe(true);

  // 8. 重新预约同一会议室和时段
  await room.getByRole("button", { name: "选择这间" }).click();
  await page.getByTestId("meeting-title").fill(rebookedTitle);
  await page.getByTestId("organizer").fill("自动测试");
  await page.getByTestId("submit-booking").click();
  await expect(page.getByTestId("toast")).toContainText("预约成功");
  await expect(list).toContainText(rebookedTitle);
  await expect(room).toContainText("时段冲突");
});

test("重复取消返回 404 且不影响其他预约", async ({ request }) => {
  const date = futureDate(runOffset + 3);
  const firstTitle = `取消-甲 ${Date.now()}`;
  const secondTitle = `取消-乙 ${Date.now()}`;

  // 10. 两条独立预约，取消其中一条不应影响另一条
  const first = {
    roomId: "xinghe",
    date,
    startTime: "14:00",
    endTime: "15:00",
    organizer: "接口测试",
    title: firstTitle
  };
  const second = {
    roomId: "yunshan",
    date,
    startTime: "14:00",
    endTime: "15:00",
    organizer: "接口测试",
    title: secondTitle
  };

  const createdFirst = await request.post("/api/reservations", { data: first });
  expect(createdFirst.status()).toBe(201);
  const firstId = (await createdFirst.json()).reservation.id;

  const createdSecond = await request.post("/api/reservations", { data: second });
  expect(createdSecond.status()).toBe(201);

  // 取消成功返回 204 空体
  const removed = await request.delete(`/api/reservations/${firstId}`);
  expect(removed.status()).toBe(204);
  expect((await removed.text()).length).toBe(0);

  // 9. 重复删除同一预约返回 404
  const repeat = await request.delete(`/api/reservations/${firstId}`);
  expect(repeat.status()).toBe(404);
  await expect(repeat.json()).resolves.toMatchObject({
    error: expect.stringContaining("不存在或已取消")
  });

  const list = await (await request.get(`/api/reservations?date=${date}`)).json();
  expect(list.reservations.some((item) => item.id === firstId)).toBe(false);
  expect(list.reservations.map((item) => item.title)).toContain(secondTitle);

  // 被取消会议的时段恢复可预约，另一条预约仍占用其时段的会议室
  const rooms = await (
    await request.get(`/api/rooms?date=${date}&startTime=14:00&endTime=15:00`)
  ).json();
  expect(rooms.rooms.find((item) => item.id === "xinghe").available).toBe(true);
  expect(rooms.rooms.find((item) => item.id === "yunshan").available).toBe(false);

  // 同一会议室同一时段可以重新预约
  const rebooked = await request.post("/api/reservations", {
    data: { ...first, title: `${firstTitle} 重新预约` }
  });
  expect(rebooked.status()).toBe(201);
});
