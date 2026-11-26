# 皮臀之间

两个人各打开自己的专用链接，就能在浏览器里聊天。无需注册、登录或输入密码。

| 消息状态 | 什么时候消失 |
| --- | --- |
| 未读 | 发出后 24 小时 |
| 已读 | 从收件方首次已读回执到达起，再显示 3 小时 |

到期后双方都看不到该条消息。即使两个网页都关了，服务也会清理。应用没有备份或导出功能。消息正文在浏览器内加密，Cloudflare 只暂存密文及送达所需的时间信息。平台的时间点恢复最多可保留 30 天内的数据，因此过期密文可能还存在于平台恢复数据里。

## 上线并拿到两个入口

本项目用 Cloudflare Workers 免费档即可启动，不需要另外买域名或开 AWS 服务器。GitHub 私有仓库保存代码。先完成部署，再生成两个入口。

### 1. 部署 Worker

**浏览器方式｜希望以后提交就自动部署**

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)，打开 **Workers & Pages → Create application → GitHub**。
2. 授权 Cloudflare 只访问 `wangyuanpei8-del/private-chat-tp`，选中该仓库。Worker 名称填 `private-chat-tp`，生产分支选 `main`，根目录用仓库根目录。构建命令可以留空，部署命令用 `npx wrangler deploy`。
3. 点击 **Save and Deploy**。如果提示设置 `workers.dev` 子域，按页面提示设置。部署成功后，复制 Worker 的正式 `https://…workers.dev/` 地址。

**终端方式｜只想先试用一次**

在本机安装 Git 和 Node.js 22 或以上版本，并登录有权访问这个私有仓库的 GitHub 账号。克隆仓库后运行：

```sh
git clone https://github.com/wangyuanpei8-del/private-chat-tp.git
cd private-chat-tp
npx --yes wrangler@4 login
npx --yes wrangler@4 deploy
```

登录命令会打开 Cloudflare 授权页面。部署成功后，从终端输出复制正式网址。

### 2. 生成并启用入口

**浏览器方式｜无需安装 Node.js**

1. 在正式网址后加 `/setup/`，打开后点击 **生成两个入口**。
2. 回到 Cloudflare 的 Worker，进入 **Settings → Variables and Secrets**，分别把 `OWNER_HASH` 和 `GUEST_HASH` 添加为 **Secret**，保存并部署。只填生成页上的哈希值。
3. 保存「你的链接」，把「对方的链接」发给对方。离开生成页前请保存完整链接。

**终端方式**

在仓库目录执行下面命令。把示例地址换成上一步得到的正式地址。终端还没登录 Cloudflare 时，先运行 `npx --yes wrangler@4 login`。

```sh
node scripts/links.mjs https://private-chat-tp.example.workers.dev/
npx --yes wrangler@4 secret bulk .room-secrets.json
```

第一条命令会在终端打印**主入口**和**来宾入口**，同时生成只含两个凭证哈希的本地文件 `.room-secrets.json`。第二条命令把哈希配置到 Cloudflare。上传成功后可以删除本地文件。保留主入口，只把来宾入口发给对方。复制时请带上地址中 `#` 后的全部字符，完整链接不用提交到 GitHub。

部署后，普通站点网址只显示入口提示。两个专用链接在凭证上传成功后才能进入。

## 试用

1. 用主入口打开聊天，发送一条测试消息，确认发送侧显示「未读」。
2. 用另一个浏览器或无痕窗口打开来宾入口，确认能看到消息，然后用来宾入口回复一条。
3. 切回主入口，确认收到回复，原来那条消息变成「已读」。
4. 两边都关掉网页，再重开其中一边，确认未到期的消息仍能显示。

## 常见问题

- **看到「等待专用链接」**：请确认打开的是完整主入口或来宾入口。
- **看到「入口无效」**：请确认两个 Secret 已保存并部署，而且网址属于同一个 Worker。
- **生成入口时提示文件已存在**：脚本会保护已有的 `.room-secrets.json`。首次配置还没完成时，使用已有文件继续上传，并保留那次生成的链接。
- **部署找不到仓库**：检查 Cloudflare 的 GitHub 授权是否包含这个私有仓库。用浏览器连接 GitHub 时，Worker 名称要与 `wrangler.jsonc` 中的名称一致。

## 相关文档

- [Cloudflare Workers 从 GitHub 部署](https://developers.cloudflare.com/workers/ci-cd/builds/)
- [Wrangler 的密钥配置命令](https://developers.cloudflare.com/workers/wrangler/commands/workers/#secret-bulk)
