# 皮臀之间

两个人专用的加密聊天室。各自打开自己的链接就能聊，不用注册、登录或输入密码。

| 消息状态 | 什么时候消失 |
| --- | --- |
| 未读 | 发出后 24 小时 |
| 已读 | 对方读到后再保留 3 小时 |

- 消息在浏览器里用 AES-GCM 加密后才发出。服务器只存密文，读不到内容，也看不到链接本身（只存链接的哈希）。
- 到期后服务器自动删除，即使两边都关了网页。没有备份或导出。Cloudflare 的底层恢复数据里可能仍短暂保留过期密文。
- 自己发的消息可以撤回。窗口切到后台时，聊天内容会被遮住。
- 完全免费：Cloudflare Workers 免费档足够两个人日常使用，不需要买域名。

## 上线

### 1. 部署 Worker（只需一次）

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)，打开 **Workers & Pages → Create application → 导入 GitHub 仓库**。
2. 选中 `wangyuanpei8-del/private-chat-tp`。Worker 名称填 `private-chat-tp`，生产分支选 `main`，构建命令留空，部署命令用 `npx wrangler deploy`。
3. 点 **Save and Deploy**。之后每次合并到 `main` 都会自动部署。
4. 建议在 Worker → Settings → Build 里关掉 **Builds for non-production branches**。非 `main` 分支的预览构建用的是 `wrangler preview`，它还不支持本项目用到的 Durable Object，会在 PR 上显示失败，但不影响正式网站。

### 2. 生成两条链接

1. 打开 `https://<你的 Worker 地址>/setup/`，点 **生成并启用**。
2. 复制「你的链接」自己保存，把「对方的链接」私下发给对方。

完成。**不需要**在 Cloudflare 后台填任何 Secret。

> 第一次打开 `/setup/` 的人会认领这个聊天室，所以部署完请尽快完成这一步。设置好之后，别人再打开 `/setup/` 也改不了。

### 更换链接

链接泄露了或想重新开始：打开 `/setup/`，粘贴现在的**主入口链接**，点「更换」。旧的两条链接立即失效，现有消息全部清空。来宾链接不能用来更换。

## 常见问题

- **「这条链接已失效」**：链接复制不完整（`#` 后面的字符都要带上），或者已经更换过链接。
- **「聊天室还没有设置」**：去 `/setup/` 点一次「生成并启用」。
- **以前在 Cloudflare 里加过 `OWNER_HASH` / `GUEST_HASH`**：新版本不再使用它们，可以在 Settings → Variables and Secrets 里删掉，不删也没有影响。

## 用量

页面在前台时每 2.5 秒同步一次，在后台时每 30 秒一次，只在有新消息时才下载密文。两个人全天挂着也远低于免费档每天 10 万次请求的额度。

## 本地开发

```sh
npx wrangler@4 dev
```

然后打开 <http://localhost:8787/setup/>。

## 文件

- `worker.mjs`：Worker 入口和 Durable Object `Room`（存消息、链接哈希，负责到期清理）。
- `auth.mjs`：哈希和常量时间比较。
- `public/`：聊天页 `index.html`、`chat.js`、`chat.css`，设置页 `setup/`。
