# Meeting Room E2E

会议室预约演示项目的部署与端到端测试仓库。它把相邻目录中的 Web 和 API 仓库组合为一个可运行应用。

## 一键部署

确保三个仓库目录互为同级目录：

```text
meeting-room-web/
meeting-room-api/
meeting-room-e2e/
```

然后执行：

```bash
docker compose up --build
```

浏览器访问：<http://localhost:8080>

停止服务：

```bash
docker compose down
```

## 端到端验证

```bash
npm install
npm run stack:up
npm run test:e2e
npm run stack:down
```

测试覆盖会议室查询、预约成功和时间冲突拦截，以及取消预约全链路（确认信息、重复删除 404、时段释放、重新预约、单条取消隔离性）。

## 无 Docker 环境运行

若环境没有 Docker，可用本地进程栈替代 `stack:up` / `test:e2e` / `stack:down`。脚本会在相邻目录启动 API（:3000）与静态 Web（:8080，`/api` 反向代理），运行项目本地 Playwright，并在结束时无论成功失败都清理子进程：

```bash
npm ci
PLAYWRIGHT_BROWSERS_PATH=/ms-playwright npm run test:e2e:local
```

不执行 `playwright install`；浏览器需预先安装在 `PLAYWRIGHT_BROWSERS_PATH` 指定目录。失败时的 trace 与截图位于 `test-results/`，HTML 报告位于 `playwright-report/`。
