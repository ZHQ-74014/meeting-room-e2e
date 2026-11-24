import crypto from "node:crypto";
import { expect, test } from "@playwright/test";

// Far-future offsets cannot collide with booking.spec.js (30..20029).
const runOffset = 30000 + crypto.randomInt(1000);

function futureDate(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function uniqueTitle(prefix) {
  return `${prefix} ${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
}

test("取消预约全链路：创建、核对确认信息、取消、释放时段并重新预约", async ({ page, request }) => {
  const date = futureDate(runOffset);
  const startTime = "10:00";
  const endTime = "11:00";
  const firstTitle = uniqueTitle("取消链路甲");
  const secondTitle = uniqueTitle("取消链路乙");

  // 1. 打开页面并查询未来日期的空闲会议室
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /找一间刚刚好的/ })).toBeVisible();
  await expect(page.getByTestId("api-status")).toContainText("服务连接正常");

  await page.getByTestId("date-input").fill(date);
  await page.getByTestId("start-time").fill(startTime);
  await page.getByTestId("end-time").fill(endTime);
  await page.getByTestId("refresh-rooms").click();

  const room = page.getByTestId("room-card").filter({ hasText: "海棠厅" });
  await expect(room).toContainText("可预约");
  await room.getByRole("button", { name: "选择这间" }).click();

  // 2. 创建唯一预约，并确认出现在当日列表且占用时段
  await page.getByTestId("meeting-title").fill(firstTitle);
  await page.getByTestId("organizer").fill("端到端测试");
  await page.getByTestId("submit-booking").click();

  await expect(page.getByTestId("toast")).toContainText("预约成功");
  await expect(page.getByTestId("reservation-list")).toContainText(firstTitle);
  await expect(room).toContainText("时段冲突");

  // 3. 点击该预约的取消预约按钮
  const row = page.locator(".reservation-row").filter({ hasText: firstTitle });
  await expect(row).toHaveCount(1);
  const cancelButton = row.getByRole("button", { name: /取消预约/ });
  await expect(cancelButton).toBeVisible();
  const reservationId = await cancelButton.getAttribute("data-reservation-id");
  expect(reservationId).toBeTruthy();

  await cancelButton.click();

  // 4. 核对确认界面中的会议主题、会议室和时段
  const dialog = page.getByTestId("cancel-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("cancel-dialog-title-value")).toHaveText(firstTitle);
  await expect(page.getByTestId("cancel-dialog-room-value")).toHaveText("海棠厅");
  await expect(page.getByTestId("cancel-dialog-time-value")).toHaveText(`${startTime}–${endTime}`);

  // 关闭确认界面不得发送 DELETE，预约保持不变
  await page.getByTestId("dismiss-cancel").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("reservation-list")).toContainText(firstTitle);
  const afterDismiss = await request.get(`/api/reservations?date=${date}`);
  expect(afterDismiss.status()).toBe(200);
  expect((await afterDismiss.json()).reservations.some((item) => item.id === reservationId)).toBe(true);

  // 5. 重新打开确认界面并确认取消；延迟真实 DELETE 以验证请求期间按钮禁用
  await cancelButton.click();
  await expect(dialog).toBeVisible();
  await page.route("**/api/reservations/*", async (route) => {
    if (route.request().method() === "DELETE") {
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    await route.continue();
  });
  const confirmButton = page.getByTestId("confirm-cancel");
  await confirmButton.click();
  await expect(confirmButton).toBeDisabled();
  await expect(confirmButton).toContainText("正在取消…");
  await expect(page.getByTestId("dismiss-cancel")).toBeDisabled();

  // 6. 验证预约从页面消失
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("toast")).toContainText("预约已取消");
  await expect(page.getByTestId("reservation-list")).not.toContainText(firstTitle);

  // 7. 验证原会议室和时段恢复可预约（页面 + 接口）
  await expect(room).toContainText("可预约");
  const roomsAfter = await request.get(
    `/api/rooms?date=${date}&startTime=${startTime}&endTime=${endTime}`
  );
  expect(roomsAfter.status()).toBe(200);
  const haitang = (await roomsAfter.json()).rooms.find((item) => item.id === "haitang");
  expect(haitang.available).toBe(true);
  const listAfter = await request.get(`/api/reservations?date=${date}`);
  expect((await listAfter.json()).reservations.some((item) => item.id === reservationId)).toBe(false);

  // 9. 验证重复删除返回 404
  const repeatDelete = await request.delete(`/api/reservations/${reservationId}`);
  expect(repeatDelete.status()).toBe(404);
  await expect(repeatDelete.json()).resolves.toMatchObject({ error: "预约不存在或已取消" });

  // 8. 重新预约同一会议室和时段
  await room.getByRole("button", { name: "选择这间" }).click();
  await page.getByTestId("meeting-title").fill(secondTitle);
  await page.getByTestId("organizer").fill("端到端测试");
  await page.getByTestId("submit-booking").click();
  await expect(page.getByTestId("toast")).toContainText("预约成功");
  await expect(page.getByTestId("reservation-list")).toContainText(secondTitle);
  await expect(room).toContainText("时段冲突");
});

test("接口：重复删除 404、非法 ID 400，且取消一条预约不影响其他预约", async ({ request }) => {
  const date = futureDate(runOffset + 1);
  const first = {
    roomId: "xinghe",
    date,
    startTime: "13:00",
    endTime: "14:00",
    organizer: "接口测试",
    title: uniqueTitle("隔离甲")
  };
  const second = {
    roomId: "yunshan",
    date,
    startTime: "15:00",
    endTime: "16:00",
    organizer: "接口测试",
    title: uniqueTitle("隔离乙")
  };

  const createdFirst = await request.post("/api/reservations", { data: first });
  expect(createdFirst.status()).toBe(201);
  const firstId = (await createdFirst.json()).reservation.id;
  const createdSecond = await request.post("/api/reservations", { data: second });
  expect(createdSecond.status()).toBe(201);
  const secondId = (await createdSecond.json()).reservation.id;

  const deleted = await request.delete(`/api/reservations/${firstId}`);
  expect(deleted.status()).toBe(204);
  expect(await deleted.text()).toBe("");

  const repeat = await request.delete(`/api/reservations/${firstId}`);
  expect(repeat.status()).toBe(404);
  await expect(repeat.json()).resolves.toMatchObject({ error: "预约不存在或已取消" });

  const invalid = await request.delete("/api/reservations/not-a-uuid");
  expect(invalid.status()).toBe(400);
  const invalidText = await invalid.text();
  const invalidBody = JSON.parse(invalidText);
  expect(typeof invalidBody.error).toBe("string");
  expect(invalidBody.error.length).toBeGreaterThan(0);
  for (const leak of ["at ", "/workspace", "node_modules", "stack", "Error:"]) {
    expect(invalidText).not.toContain(leak);
  }

  const list = await request.get(`/api/reservations?date=${date}`);
  const reservations = (await list.json()).reservations;
  expect(reservations.some((item) => item.id === firstId)).toBe(false);
  expect(reservations.some((item) => item.id === secondId)).toBe(true);

  const firstSlot = await request.get(
    `/api/rooms?date=${date}&startTime=${first.startTime}&endTime=${first.endTime}`
  );
  expect((await firstSlot.json()).rooms.find((item) => item.id === "xinghe").available).toBe(true);
  const secondSlot = await request.get(
    `/api/rooms?date=${date}&startTime=${second.startTime}&endTime=${second.endTime}`
  );
  expect((await secondSlot.json()).rooms.find((item) => item.id === "yunshan").available).toBe(false);

  // 被释放的时段可以重新预约
  const rebooked = await request.post("/api/reservations", {
    data: { ...first, title: uniqueTitle("隔离重约") }
  });
  expect(rebooked.status()).toBe(201);
});
