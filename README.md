# 皮臀之间

两个人专用的加密聊天室，完全放在 GitHub 上，不花钱、不用服务器。

| 消息状态 | 什么时候消失 |
| --- | --- |
| 未读 | 发出后 24 小时 |
| 已读 | 对方看到后 3 小时 |

- **网页**放在 GitHub Pages：`https://wangyuanpei8-del.github.io/private-chat-tp/`
- **消息**存成本仓库里一个上锁 issue 的评论。发送前先在浏览器里用 AES-GCM 加密，GitHub 上只能看到乱码；密钥只在两条专用链接的 `#` 后面，不会发给任何服务器。
- **自动删除**有两层：任何一方打开网页时会顺手删掉到期的消息；另外 GitHub Actions 每 15 分钟清理一次（GitHub 的定时任务经常晚几分钟，所以实际删除可能比规定时间晚十几分钟）。
- 自己发的消息可以撤回。窗口切到后台时，聊天内容会被遮住。
- 中国大陆一般不翻墙也能打开 github.io 和 GitHub API，但 GitHub 在大陆没有保证，偶尔会慢或短暂打不开。

## 上线（只需一次）

### 1. 把仓库改成公开，开启 Pages

免费账号的 GitHub Pages 只能用在公开仓库上。公开后别人能看到代码和加密后的乱码，看不到聊天内容。

1. 仓库 **Settings → General**，拉到最下面 **Danger Zone → Change repository visibility → Public**。
2. 仓库 **Settings → Pages**，**Source** 选 **Deploy from a branch**，分支选 `main`，目录选 `/ (root)`，点 **Save**。
3. 等一两分钟，打开 `https://wangyuanpei8-del.github.io/private-chat-tp/`，能看到「这是一个私人聊天室」就成功了。

确认 **Settings → General → Features** 里 **Issues** 是勾上的（默认就是）。

### 2. 生成 GitHub 令牌

两个人共用一个令牌，它只能读写这个仓库的 Issues，碰不到你别的东西。对方**不需要** GitHub 账号。

1. 打开 <https://github.com/settings/personal-access-tokens/new>（Fine-grained token）。
2. **Token name** 随便填，比如 `chat`。**Expiration** 选最长的（或 No expiration，如果有这个选项）。令牌过期后聊天会提示「令牌失效」，到时候重新做一次第 2、3 步即可。
3. **Repository access** 选 **Only select repositories**，选中 `private-chat-tp`。
4. **Permissions → Repository permissions** 里找到 **Issues**，改成 **Read and write**。其他都不用动。
5. 点 **Generate token**，复制 `github_pat_` 开头的那串。

### 3. 生成两条链接

1. 打开 `https://wangyuanpei8-del.github.io/private-chat-tp/setup/`，粘贴令牌，点「生成链接」。
2. 「你的链接」自己收藏好，「对方的链接」私下发给对方。

**链接就是钥匙**，里面有令牌和密钥，不要发到公开的地方。

### 换链接 / 让旧链接失效

去 <https://github.com/settings/personal-access-tokens> 删掉旧令牌，旧链接立即失效。然后重新做第 2、3 步。旧聊天室里的消息照样会被定时清理掉。

## 以前的 Cloudflare 版本

新版本不再用 Cloudflare。

1. Cloudflare Dashboard → **Workers & Pages** → 点进 `private-chat-tp` → **Settings** → 最下面 **Delete**。
2. 不想再收到 Cloudflare 构建邮件的话：GitHub 头像 → **Settings → Applications → Installed GitHub Apps**，找到 **Cloudflare Workers and Pages**，**Configure** 里把这个仓库去掉，或者直接 **Uninstall**。

## 常见问题

- **「这条链接已失效」/「令牌失效」**：令牌过期或被删了，重新做第 2、3 步。
- **「找不到聊天室，或令牌没有权限」**：令牌没选对仓库，或 Issues 权限不是 Read and write。
- **对方打不开**：先确认链接完整（`#` 后面的都要带上）。微信里打不开的话，点右上角用系统浏览器打开。
- **定时清理停了**：公开仓库 60 天没有任何提交时，GitHub 会自动暂停定时任务。去 **Actions → 清理过期消息** 点 **Enable workflow** 即可。打开网页时也会顺手清理，所以影响不大。

## 用量

页面在前台时每 3 秒检查一次新消息，没有新消息时 GitHub 不计入请求额度。令牌每小时 5000 次的额度两个人正常聊天用不完。

## 文件

- `index.html`、`chat.js`、`chat.css`：聊天页。
- `setup/`：生成链接的页面。
- `common.js`：加密、消息格式、到期规则。
- `.github/workflows/cleanup.yml`：定时删除过期消息。

本地预览：在仓库目录运行 `python3 -m http.server`，打开 `http://localhost:8000/setup/?repo=wangyuanpei8-del/private-chat-tp`（链接里也要带上 `?repo=…`）。
