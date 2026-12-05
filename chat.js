import {
  LINK_PATTERN, DEFAULT_TITLE, decodeName, HOUR, READ_TTL, UNREAD_TTL, CHUNK_CHARS, CONFIG_MARK,
  repoFromLocation, makeApi, importKey, toBase64, fromBase64, encryptBytes, decryptBytes, encryptJson, decryptJson,
  packPayload, unpackPayload, formatBody, parseBody, expiresAt, cacheGet, cacheSet, cacheDelete,
} from './common.js?v=83';

const $ = selector => document.querySelector(selector);
const status = $('#status');
const form = $('#composer');
const draft = $('#draft');
const DRAFT_KEY = 'notes-draft';
let busy = () => false; // set by start(): true while messages are being sent
const sendButton = $('#send');
const errorBox = $('#error');
const panel = $('#conversation');
const list = $('#messages');
const empty = $('#empty');
const emptyTitle = $('#empty-title');
const emptyDetail = $('#empty-detail');
const veil = $('#veil');
const more = $('#more');

// Keep the app exactly over the visible area (also while the iPhone keyboard is up), so the page never slides.
if (window.visualViewport) {
  const root = document.documentElement.style;
  let frame = 0, height = -1, top = -1, full = 0;
  const fit = () => {
    frame = 0;
    // Only follow the visible area while the keyboard is up; otherwise simply fill the page.
    // Measured against the tallest height seen: newer iPhones shrink innerHeight along with the
    // keyboard, so comparing with it missed the keyboard, the app stayed full height and iOS
    // pushed the header off the top of the screen.
    full = Math.max(full, innerHeight, Math.round(visualViewport.height));
    const keyboard = full - visualViewport.height > 150;
    document.documentElement.toggleAttribute('data-keyboard', keyboard);
    const h = keyboard ? Math.round(visualViewport.height) : 0;
    const t = keyboard ? Math.max(0, Math.round(visualViewport.offsetTop)) : 0;
    if (h !== height) { height = h; h ? root.setProperty('--app-height', h + 'px') : root.removeProperty('--app-height'); }
    if (t !== top) root.setProperty('--app-top', (top = t) + 'px');
  };
  // At most once per frame: the keyboard animation fires many events.
  const queueFit = () => { frame ||= requestAnimationFrame(fit); };
  visualViewport.addEventListener('resize', queueFit);
  visualViewport.addEventListener('scroll', queueFit);
  addEventListener('orientationchange', () => setTimeout(() => { full = 0; queueFit(); }, 300)); // a new shape: measure again
  fit();
}

const MINUTE = 60 * 1000;
const POLL_ACTIVE = 1000; // someone wrote in the last minute
const POLL_FOCUSED = 2000;
const POLL_VISIBLE = 4000;
const POLL_HIDDEN = 30000;
// Presence: one encrypted comment per person, edited while the page is open.
const PRESENCE = 'pc1p ';
// Push notifications: VAPID key (the push service checks it) and the key that seals each phone's
// push address so only the notify workflow can read it. Both private halves live in a repo secret.
const PUSH_VAPID = 'BOPb401W2tNC62TTYM2HfV_fK3tSFDVWkuxUEIL9_e1q-AeDIfL7C8cJ_jnl6gDKi6kOCkPQLLvA_0bq1vOCu1U';
const PUSH_SEAL = 'BLIVWd43NSoMecgOgV2L_eN3gLAFUIwSmRA2cpxHNPlrH4AdGUhAj_WweKvVSc5-YXEU3XccjrUSO9LPQHIADe0';
const PUSH_MARK = 'pc1push ';
const BADGE = 'notes-badge'; // localStorage flag and the cache the service worker reads (not 'notes-v…': survives updates)
const PUSH_ID = 'notes-push';
const BEAT = 60 * 1000;          // heartbeat while the page is visible
const ONLINE_WINDOW = 150 * 1000; // counts as online if the last heartbeat is this recent
const NEW_OPEN_AFTER = 60 * 1000; // back after being away this long = a new open
const IMAGE_UPLOADS = 3; // picture pieces uploading at once (one picture is ~3): a text sent meanwhile shares the line with few
const VIDEO_SECONDS = 5; // a short clip: only the first 5 seconds are sent
const VIDEO_MAX = 900 * 1024; // after compression; a 5 s clip is usually ~200 KB
// One clip plays at a time; all stop when the chat is left or covered.
const pauseClips = (except = null) => document.querySelectorAll('#messages video').forEach(v => { if (v !== except && !v.paused) v.pause(); });
const isVideo = payload => Boolean(payload?.img?.blob?.type?.startsWith('video/'));
const IMAGE_BUDGET = 90 * 1024; // bytes after compression (~2–3 comments): quick on a slow link; the chat shows small tiles
const REACTIONS = ['❤️', '😂', '👍', '😮', '😢', '🙏'];
const SAVED_LINK = 'notes-link';
const OUTBOX = 'notes-outbox:'; // + room: pictures still uploading, finished on the next open
const THEME = 'notes-theme';
const FONT = 'notes-font';
const DEVICE = 'notes-device';
const RECENT_AVATARS = 'notes-avatars-recent'; // my last two uploaded avatars, this device only
const SEEN_VERSION = 'notes-version';
// Update notes, newest first. Shown once after an update, and kept under ⋯ → 更新记录.
const CHANGES = [
  { v: 83, date: '12月5日', items: ['发视频的预览里也有“镜像”按钮，可以左右翻转后再发'] },
  { v: 82, date: '12月5日', items: ['电脑上全屏播放视频时显示完整画面（不再被裁掉），点画面用播放器自己的按钮控制'] },
  { v: 81, date: '12月5日', items: ['视频压缩时画面卡住，不会再把没录完整的视频发出去，会提示重新发送', '压缩中点“取消”会立刻停下，不再在后台继续压', '选很长的视频也能马上看到预览，不会先把整段读进内存', '全屏看视频时，背后的新消息不算已读；退出全屏后才算', 'GitHub 限流等待期间，切回窗口不会提前发请求', '按视频稍久一点松手也能播放（之前有一小段时间按了没反应）', '换图解锁提示改为“回张图或视频解锁”'] },
  { v: 80, date: '12月5日', items: ['长按视频弹出菜单时不会顺带开始播放；电脑上双击视频不会误点 ❤️', '这台设备放不了的视频会写明“放不了，长按可保存”，不再是点了没反应', '压缩视频时切到别的 App，会提示重新发送，不会发出半截视频', '按 Esc 关掉视频预览时会释放选中的视频，不占内存'] },
  { v: 79, date: '12月5日', items: ['可以发短视频了：点图片按钮选视频，自动只取前 5 秒、压成小画质再加密发送（几秒钟处理完）', '聊天里显示封面和 ▶，点一下就地播放（有声音），再点暂停；长按可全屏播放或保存视频'] },
  { v: 78, date: '12月5日', items: ['电脑上发图预览时，用 Tab 选中“取消”等按钮再按 Enter，会执行那个按钮，不会误发照片', '心情到期被盖住时不算“正在看”，对方发消息你的手机照常收到通知；更新完心情，电脑上输入框自动回到可打字状态', 'GitHub 限流时按它给的时间等待再连，顶部显示“GitHub 暂时限流，稍后自动恢复”', '慢网打开时，已经往上翻看旧消息就不会再被拉回底部', '两个人当天第一句话同时发出时，连续天数也不会漏记'] },
  { v: 77, date: '12月4日', items: ['表情面板去掉了“最近用过”，只显示收藏的表情（置顶的在前，新加的在前）'] },
  { v: 76, date: '12月4日', items: ['顶部右边的“连续天数”和“心情倒计时”叠到 ⋯ 下面，不再挤短左边的在线状态和心情文字'] },
  { v: 75, date: '12月4日', items: ['右上角新增心情倒计时“⏳2:15”：离下次必须更新心情还有多久，最后 15 分钟变红；点一下能看到两个人各自还剩多久', '时间一到，聊天马上盖住等你更新，不再晚几十秒'] },
  { v: 74, date: '12月4日', items: ['每 3 小时要更新一次心情：超过 3 小时没更新，聊天会先被盖住、也不能打字，更新后马上恢复', '对方的心情可以回复：点对方的心情，选“回复这条心情”，消息上会带着那条心情', '电脑上选好图片后，按 Enter 就能直接发出去'] },
  { v: 73, date: '12月4日', items: ['电脑上不用先点输入框，直接打字就能输进去；回复时按 Esc 取消', '电脑上有未读消息、Tide 又不在最前面时，标签页的小图标会出现绿点'] },
  { v: 72, date: '12月4日', items: ['顶部右边新增“连续聊天天数”小标签：两个人当天都发过消息算一天，点一下能看从哪天开始', '按东京时间算日子，两边手机看到的天数一样；断了一天就重新开始'] },
  { v: 71, date: '12月4日', items: ['点发送更跟手：输入框马上清空，只画新的一条，不再把整个聊天记录重画一遍', '往上翻看时不会再被拉回底部；没有新消息时列表完全不动', '左滑回复只在手指正常松开时触发，滑出去或被打断不会误弹键盘', '没有新消息时不再每秒整理一遍列表，打字、滑动更省力'] },
  { v: 70, date: '12月4日', items: ['电脑上表情面板的格子不再被撑得很大，和手机上一样大小', '看大图或发图预览时切走，图片也会被遮住；看大图时盖住的消息不会被算成已读', '引用的原消息撤回或消失后，引用处只显示“原消息已消失”，不再留着原文', '表情备份更可靠：中间缺了一片也能发现并补传，老的备份会重新核对一遍', '表情备份状态写得更清楚：正在上传、已备份几张、哪几张没传上', '自动清理删不掉消息时会如实报错，不再假装成功'] },
  { v: 69, date: '12月4日', items: ['消息真正出现在屏幕上才算已读：往上翻旧消息时，下面新来的消息不会提前开始 3 小时倒计时', '修好：回的图还没发出去或发送失败时，对方的换图就被解锁了', '修好：表情备份传到一半断了，会被当成已备份；现在缺了会自动补传', '设置里新增“设备与备份”一组，能看到表情备份了几张', '浅色模式里的时间、已读、在线等小字更清楚了'] },
  { v: 68, date: '12月4日', items: ['表情包会自动加密备份到云端：重新添加到主屏幕、紧急脱险、换手机、在电脑上打开，收藏的表情都还在', '收藏、删除、置顶会同步到你自己的所有设备；你和对方的表情包各存各的', '备份和聊天分开存，不影响收发消息的速度'] },
  { v: 67, date: '12月4日', items: ['修好换头像时，换下来的那张没有留在“最近两张”里的问题'] },
  { v: 66, date: '12月4日', items: ['更换头像只能上传自己的图片，不再提供默认小动物', '最近上传过的两张头像会留在选择框里，点一下就能换回去（只存在这台设备上）', '设置里“复制我的链接”挪到了“更新记录”下面'] },
  { v: 65, date: '12月3日', items: ['修好用拼音输入时，字还没选完就点“发送”，之后输入框打不进字的问题'] },
  { v: 64, date: '12月2日', items: ['打字时键盘弹起，顶部对方的头像、心情和在线状态也会一直留在屏幕上'] },
  { v: 63, date: '12月2日', items: ['电脑和手机同时登录同一个人时：手机退到后台不会再让对方以为你下线了（电脑还开着就算在线）', '电脑上 Tide 窗口被别的窗口挡住时算“没在看”：手机照常收到通知，对方也不会看到你在线', '电脑上可以把图片直接拖进聊天发送', '修好 Mac 上用中文/日文输入法时，按回车选字会把消息直接发出去的问题'] },
  { v: 62, date: '12月2日', items: ['修好 iPhone 上第一次打开表情面板时格子叠在一起的问题'] },
  { v: 61, date: '12月2日', items: ['表情面板里每个格子都一样大了：长图、宽图都完整缩在正方形格子里，不会再撑乱或被切掉'] },
  { v: 60, date: '12月2日', items: ['改心情后，自己的聊天里也会出现一行“我 把心情改成 …”，双方都能看到', '全面检查后修了两处小问题：紧急脱险的几秒里，聊天内容偶尔会重新闪出来；对方很多天前设的“一直显示”心情，提醒行会挂在聊天最上面（现在只显示 24 小时内改的）'] },
  { v: 59, date: '12月2日', items: ['你们俩同时在线时，对方头像会一圈圈泛起轻轻的波纹', '修好紧急脱险的一个漏洞：退出时如果正好来了新消息，聊天缓存可能会被重新写回手机']  },
  { v: 58, date: '12月2日', items: ['设置里新增“复制我的链接”：重新添加主屏幕或换手机前，先复制下来，之后粘贴就能进来'] },
  { v: 57, date: '12月2日', items: ['来消息的通知改成“New wave”'] },
  { v: 56, date: '12月2日', items: ['App 正式改名 Tide，换上新图标', '主屏幕上的名字和图标要删掉旧图标、重新“添加到主屏幕”才会更新'] },
  { v: 55, date: '12月2日', items: ['对方改了心情，聊天里会出现一行小字提醒（比如“xx 把心情改成 🍜 饿了 · 15:58”），点一下能看完整心情', '这行提醒只在自己手机上显示，不会多发请求；心情消失后提醒也会消失'] },
  { v: 54, date: '12月2日', items: ['退出改名为“在这台设备上退出（紧急脱险）”，点第一下会说明后果，再点一次才退出', '退出时会清掉这台手机上和聊天有关的所有东西（链接、密码、缓存、心情等），聊天内容立刻从屏幕上消失；表情包收藏保留', '开了进入密码的话，连续输错 5 次会自动紧急脱险'] },
  { v: 53, date: '12月2日', items: ['设置分成“外观”和“隐私和提醒”两组，深色模式、密码、通知、角标都改成开关，一眼看出开没开', '新增字体大小：小 / 标准 / 大（只影响这台手机）', '“在这台设备上退出”要点两次才会退出，防止误点'] },
  { v: 52, date: '12月2日', items: ['新风格：哑光纸感，去掉了网格、金属和发光', '深色是暖炭黑，浅色是米白纸色，背景带细颗粒', '我的气泡换成墨绿色'] },
  { v: 51, date: '12月2日', items: ['对方名字挪到头像右边、气泡上方，更省地方', '时间那一行变小变淡，聊天内容更突出', '顶部重新排：对方心情最大，表情挂在对方头像角上；在线状态在下面，我自己那行最淡', '输入框没字时“发送”按钮变淡'] },
  { v: 50, date: '12月2日', items: ['对方的名字移到聊天里，显示在对方头像上方（每段连续消息只显示一次）', '最上面改成：对方头像、对方在线状态、对方心情，以及我自己的状态', '点对方的心情可以看完整内容'] },
  { v: 49, date: '12月2日', items: ['表情保存失败时会明确提示，不会再显示“已保存”', '发表情更省电：只记下用过的时间，不再重写全部表情', '500KB 以内的动图收藏后还会动；更大的会提示“存成了静态表情”'] },
  { v: 48, date: '12月2日', items: ['顶部的心情不会再把名字和“今天打开几次”挤掉：太长时只缩短心情，点对方名字那一行可以看完整的心情', '修好快速连点 😊 可能出现两个表情面板的问题'] },
  { v: 47, date: '12月2日', items: ['新增表情包：点输入框旁边的 😊 发表情；点 ＋ 从相册添加，或在聊天里长按图片 → 保存到这台设备的表情（长按表情可以置顶、删除）', '新增心情状态：点顶部自己那一行设置，对方会在你名字旁边看到'] },
  { v: 46, date: '12月2日', items: ['更新记录显示版本号，标题里能看到当前是哪一版', '更新更及时：新版本安装时一定拿最新的页面，不会被旧页面耽搁'] },
  { v: 45, date: '12月2日', items: ['修好偶尔刚收到的消息闪一下又消失', '发图更快：图片各段真正同时上传，某段失败也不会重复上传', '在这台设备上退出后，不会再收到通知和角标'] },
  { v: 44, date: '12月2日', items: ['新消息一到马上显示，不再等旧图片补完', '对方看图后标已读不再把整张图重新上传，国内更省流量、更快', '连发几张图时，中间发的文字不会被图片挤慢', '很久没发出去的消息会显示“未送达”，可以重发或删除，不会悄悄丢掉'] },
  { v: 43, date: '12月2日', items: ['切回应用时自动检查更新，不用再划掉重开', '图片压得更小，对方收图更快', '文字发完马上切走也不会丢，下次打开自动补发'] },
  { v: 42, date: '12月1日', items: ['网慢时收消息更稳：大图片下载慢不会再被中途放弃重来，文字消息不再排在图片后面等'] },
  { v: 41, date: '12月1日', items: ['发图后马上离开应用也不怕了：没传完的图片下次打开会自动补传', '发图更快：图片各段同时上传'] },
  { v: 40, date: '12月1日', items: ['聊天里的图片改成统一的小方块，点开看清晰大图', '新增以图换图：发图时点“换图”，对方要回一张图才能看清', '新增图标角标：⋯ → 开启图标角标，来消息时主屏幕图标右上角显示数字'] },
  { v: 39, date: '12月1日', items: ['新增消息通知：点右上角 ⋯ → 开启通知，对方发消息时会收到“降价啦，点击查看宝贝详情>>”'] },
  { v: 38, date: '11月30日', items: ['修好“今天打开次数”在重新添加到主屏幕后被清零的问题'] },
  { v: 37, date: '11月30日', items: ['收消息更快：新消息一到就显示，不再陪着房间状态一起等', '弱网下文字不会重复发送，发送中和发送后始终是同一个气泡', '自动更新会等消息发完再切换，正在打的字会保留'] },
  { v: 36, date: '11月30日', items: ['图片秒出：对方先看到模糊的小图，清晰版到了自动替换', '发图更快：图片分段两段同时上传', '网络抖动后恢复更快：页面开着时最多 5 秒就重试，网络恢复立刻同步'] },
  { v: 35, date: '11月30日', items: ['修好手机上点“镜像”后按钮没反应：翻转后的图片不会再挡住按钮'] },
  { v: 34, date: '11月30日', items: ['修好选图片后预览卡住：照片先读进内存再处理，大图处理更快', '预览还在处理时也可以直接点发送'] },
  { v: 33, date: '11月30日', items: ['图片预览不再卡：先缩小再显示，三个按钮点了马上有反应'] },
  { v: 32, date: '11月30日', items: ['发图片前先预览，可以点“镜像”左右翻转；前置摄像头自拍会自动镜像'] },
  { v: 31, date: '11月29日', items: ['同步更省流量：有消息被删除时只核对编号，不再重新下载整个聊天', '图片压得更小，发送和加载都更快'] },
  { v: 30, date: '11月29日', items: ['修好上一版导致的“一直未读”和连接很慢：不再反复下载整个聊天记录', '已读标记先发，对方看到后更快显示已读'] },
  { v: 29, date: '11月29日', items: ['顶部对方的在线时间单独一行，不会再被截断', '修好图片偶尔一直显示“加载中”的问题', '新增保存图片：打开大图点“保存图片”，或长按图片消息'] },
  { v: 28, date: '11月29日', items: ['修好头像加入后页面被撑宽、右边被切掉的问题', '自己的头像也会显示在自己的消息旁边', '头像改到每段话的第一句旁边'] },
  { v: 27, date: '11月29日', items: ['新增头像：⋯ → 更换头像，可以选内置的小动物，也可以上传自己的图片'] },
  { v: 26, date: '11月29日', items: ['顶部也显示自己的名字和今天打开了几次'] },
  { v: 25, date: '11月29日', items: ['顶部去掉 Notes 标题，只显示对方名字和在线状态'] },
  { v: 24, date: '11月29日', items: ['顶部标题栏变窄，聊天区域更大', '输入框稍微加大，更好点'] },
  { v: 23, date: '11月29日', items: ['修复 iPhone 主屏幕 App 底部的空白条（需要删掉图标后重新添加到主屏幕一次）', '更新记录太长时可以滚动查看'] },
  { v: 22, date: '11月29日', items: ['修复 iPhone 上底部输入栏被挤出屏幕的问题'] },
  { v: 21, date: '11月29日', items: ['整体更流畅：打字、发消息、显示时间都更省力', '底部铺满屏幕，输入框调小、更贴合'] },
  { v: 20, date: '11月29日', items: ['发送后输入框和键盘保持打开，可以连续发送', '点一下聊天内容，键盘就会收起'] },
  { v: 19, date: '11月29日', items: ['点输入框、弹出键盘时更顺滑，聊天内容不再乱跳', '新增更新公告，以后每次更新都能在 ⋯ → 更新记录 里看到'] },
  { v: 18, date: '11月29日', items: ['页面固定，只有聊天内容可以滑动', '有新版本时自动切换，不用再开两次', '修复网络慢时图片可能一直显示不完整的问题'] },
  { v: 17, date: '11月29日', items: ['可以设置 4 位进入密码（⋯ → 设置进入密码）', '去掉了消息通知', '标题下方更简洁，加密说明移到 ⋯ 菜单', '底部输入栏贴合屏幕，输入框更大'] },
  { v: 16, date: '11月29日', items: ['千禧复古新外观'] },
  { v: 15, date: '11月29日', items: ['显示对方最后在线时间和今天打开了几次'] },
  { v: 14, date: '11月28日', items: ['聊天页面不会再被误触放大，图片可以单独双指放大', '去掉了表情按钮'] },
  { v: 13, date: '11月28日', items: ['修复从 iPhone 主屏幕打开进不去的问题'] },
];
const VERSION = CHANGES[0].v;

// Built-in avatars: small original round critters drawn as SVG (no image files, nothing to download).
const CRITTERS = [
  { bg: '#ffe3ea', face: '#fffdfb', ears: 'round', inner: '#ffc2cf' },   // little bear
  { bg: '#e3f1ff', face: '#ffffff', ears: 'long', inner: '#ffd0dc' },    // bunny
  { bg: '#fff1d6', face: '#f6c98d', ears: 'pointy', inner: '#f2a96a' },  // ginger cat
  { bg: '#e6f7e9', face: '#fff7e8', ears: 'small', inner: '#ffc9b5' },   // hamster
  { bg: '#fff6c9', face: '#ffe066', ears: 'tuft', inner: '#ffb703' },    // chick
  { bg: '#ece6ff', face: '#d9d2f5', ears: 'none', inner: '#b8acef' },    // mochi blob
  { bg: '#dff6f3', face: '#9fdcc8', ears: 'frog', inner: '#ffffff' },    // frog
  { bg: '#f3e7dc', face: '#8d6e5a', ears: 'round', inner: '#c9a58c' },   // brown bear
];
function critterSvg({ bg, face, ears, inner }) {
  const earShapes = {
    round: `<circle cx="17" cy="20" r="7" fill="${face}"/><circle cx="47" cy="20" r="7" fill="${face}"/><circle cx="17" cy="20" r="3.5" fill="${inner}"/><circle cx="47" cy="20" r="3.5" fill="${inner}"/>`,
    long: `<ellipse cx="23" cy="13" rx="5" ry="13" fill="${face}"/><ellipse cx="41" cy="13" rx="5" ry="13" fill="${face}"/><ellipse cx="23" cy="14" rx="2.4" ry="9" fill="${inner}"/><ellipse cx="41" cy="14" rx="2.4" ry="9" fill="${inner}"/>`,
    pointy: `<path d="M12 28 L16 9 L28 21 Z" fill="${face}"/><path d="M52 28 L48 9 L36 21 Z" fill="${face}"/><path d="M16 23 L17.5 14 L24 21 Z" fill="${inner}"/><path d="M48 23 L46.5 14 L40 21 Z" fill="${inner}"/>`,
    small: `<circle cx="18" cy="23" r="5" fill="${face}"/><circle cx="46" cy="23" r="5" fill="${face}"/><circle cx="18" cy="23" r="2.5" fill="${inner}"/><circle cx="46" cy="23" r="2.5" fill="${inner}"/>`,
    tuft: `<path d="M29 16 q2 -8 4 0 q3 -6 4 1" fill="none" stroke="${inner}" stroke-width="2.2" stroke-linecap="round"/>`,
    none: '',
    frog: `<circle cx="22" cy="22" r="7" fill="${face}"/><circle cx="42" cy="22" r="7" fill="${face}"/><circle cx="22" cy="22" r="4" fill="${inner}"/><circle cx="42" cy="22" r="4" fill="${inner}"/>`,
  };
  const eyesY = ears === 'frog' ? 22 : 37;
  const beak = ears === 'tuft' ? `<path d="M29 41 L32 45 L35 41 Z" fill="#ff9f1c"/>` : `<path d="M29.5 42.5 q2.5 2.6 5 0" fill="none" stroke="#3a2e2a" stroke-width="1.6" stroke-linecap="round"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${bg}"/>${earShapes[ears]}`
    + `<ellipse cx="32" cy="38" rx="21" ry="18" fill="${face}"/>`
    + `<circle cx="25" cy="${eyesY}" r="2.3" fill="#2b2320"/><circle cx="39" cy="${eyesY}" r="2.3" fill="#2b2320"/>`
    + `<circle cx="25.7" cy="${eyesY - 0.8}" r=".7" fill="#fff"/><circle cx="39.7" cy="${eyesY - 0.8}" r=".7" fill="#fff"/>`
    + `<ellipse cx="20" cy="43" rx="3.6" ry="2.2" fill="#ff8fab" opacity=".55"/><ellipse cx="44" cy="43" rx="3.6" ry="2.2" fill="#ff8fab" opacity=".55"/>`
    + beak + '</svg>';
}
const CRITTER_URLS = CRITTERS.map(c => 'data:image/svg+xml,' + encodeURIComponent(critterSvg(c)));
// An avatar value is 'd:<n>' for a built-in one or a small JPEG data URL for an uploaded one.
const avatarUrl = (value, fallback) => {
  if (typeof value === 'string' && value.startsWith('data:image/jpeg;base64,')) return value;
  const n = Number(String(value || '').slice(2));
  return CRITTER_URLS[Number.isInteger(n) && CRITTER_URLS[n] ? n : fallback];
};
const PIN = 'notes-pin';
const PIN_MISSES = 'notes-pin-misses';
const PIN_MAX_MISSES = 5; // then the phone signs out (紧急脱险)
const LOCK_AFTER = 60 * 1000; // away this long = ask for the PIN again

function setStatus(text, state) {
  status.textContent = text;
  status.dataset.state = state;
}

function showEmpty(title, detail = '') {
  emptyTitle.textContent = title;
  emptyDetail.textContent = detail;
  empty.hidden = false;
}

// A saved link lets the home-screen icon open straight into the chat.
let hash = location.hash;
try {
  const saved = localStorage.getItem(SAVED_LINK);
  if (!hash && saved && LINK_PATTERN.test(saved)) {
    history.replaceState(null, '', saved);
    hash = saved;
  }
} catch {}
const link = LINK_PATTERN.exec(hash);
const APP_TITLE = (link?.[5] && decodeName(link[5])) || DEFAULT_TITLE;
const repo = repoFromLocation();
window.addEventListener('hashchange', () => location.reload());

if (!window.isSecureContext || !crypto.subtle) {
  setStatus('无法打开', 'error');
  showEmpty('需要 HTTPS 和较新的浏览器', '请用最新版 Chrome、Safari、Edge 或微信内置浏览器打开 https:// 开头的完整链接。');
} else if (!repo) {
  setStatus('无法打开', 'error');
  showEmpty('网页地址不对', '请通过 GitHub Pages 的地址打开（https://用户名.github.io/仓库名/）。');
} else if (!link) {
  setStatus('', 'idle');
  showEmpty(location.hash ? '链接不完整' : DEFAULT_TITLE, location.hash ? '请重新复制完整的链接，# 后面的所有字符都要带上。' : '');
  offerPaste();
} else {
  try { localStorage.setItem(SAVED_LINK, hash); } catch {}
  document.title = APP_TITLE;
  $('#name').textContent = APP_TITLE;
  if ('serviceWorker' in navigator) {
    // A new version takes over in the background; switch to it at once (unless something is being typed).
    const hadController = !!navigator.serviceWorker.controller;
    // Waits until nothing is being sent and no photo preview is open; a half-typed message is kept across the reload.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      const tryReload = () => {
        if (busy() || $('#preview')) return setTimeout(tryReload, 1500);
        try { sessionStorage.setItem(DRAFT_KEY, draft.value); } catch {}
        location.reload();
      };
      if (!draft.value.trim()) tryReload();
      else document.addEventListener('visibilitychange', tryReload, { once: true });
    });
    navigator.serviceWorker.register('sw.js').then(registration => {
      registration.update().catch(() => {});
      // iPhone resumes a home-screen app without reloading it, so look for a new version on every return too.
      let lastCheck = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - lastCheck < MINUTE) return;
        lastCheck = Date.now();
        registration.update().catch(() => {});
      });
    }).catch(() => {});
  }
  start(...link.slice(1, 5)).catch(error => {
    console.error(error);
    setStatus('无法打开', 'error');
    showEmpty('链接里的密钥无法使用', '请检查专用链接是否完整复制。');
  });
}

// A home-screen app (iPhone especially) can open without the link and with its own empty storage:
// let the person paste their link once; it is remembered on this device afterwards.
function offerPaste() {
  const box = document.createElement('form');
  box.className = 'paste';
  const input = document.createElement('input');
  input.type = 'password';
  input.placeholder = '粘贴你的专用链接';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const button = document.createElement('button');
  button.type = 'submit';
  button.textContent = '进入';
  const note = document.createElement('p');
  note.className = 'note';
  note.textContent = '只需要粘贴一次，这台设备会记住。';
  box.append(input, button, note);
  box.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    const at = text.indexOf('#');
    const fragment = at >= 0 ? text.slice(at) : '';
    if (!LINK_PATTERN.test(fragment)) {
      note.textContent = '链接不完整，请把整条链接（包括 # 后面的部分）都复制过来。';
      return;
    }
    try { localStorage.setItem(SAVED_LINK, fragment); } catch {}
    location.replace(location.pathname + location.search + fragment);
  });
  empty.append(box);
}

async function start(role, issue, token, encodedKey) {
  const key = await importKey(encodedKey);
  const api = makeApi(token);
  const base = `/repos/${repo}/issues`;
  const other = role === 'a' ? 'b' : 'a';

  /** comment id -> { id, meta, cipher, created, updated, raw } (meta null if not ours) */
  const comments = new Map();
  /** key -> message */
  const messages = new Map();
  /** key -> pending outgoing message */
  const pending = new Map();
  /** key -> { li, sig, img, url } */
  const views = new Map();
  const dayNodes = new Map();
  const payloadCache = new Map();
  const reactionCache = new Map();
  const deleting = new Set();
  const busyIds = new Set();

  let names = { a: '', b: '' };
  let avatars = { a: '', b: '' };
  // Days in a row that both people sent something: { start, end, a, b } (dates on Tokyo time) in the encrypted settings.
  let streak = {};
  let stickerIssues = { a: 0, b: 0 }; // each person's sticker backup lives on its own locked issue (number in the encrypted settings)
  const avatarOf = who => avatarUrl(avatars[who], who === 'a' ? 0 : 1);
  let issueBody = '';
  let issueEtag = null;
  let commentCount = -1;
  let sinceState = { url: '', etag: null };
  let maxUpdated = null;
  let needFull = true;
  let lastHeal = 0;
  let clockOffset = 0;
  let pollTimer;
  let syncing = false;
  let failures = 0;
  let firstLoad = true;
  let replyTo = null;
  let armed = null;
  let pendingCounter = 0;
  let resumed = false;
  let locked = false;
  let lastActivity = 0;
  let saveTimer;
  let leaving = false; // signing out: nothing may be written to this phone any more
  let myPresence = null;    // id of my presence comment
  let myOpens = [];         // times I opened the chat (last two days)
  let myOpensLoaded = false;
  let otherPresence = null; // { seen, on, opens, mood }
  // My mood: { e: emoji, t: short text, until: ms (0 = keep), at: when set }. Travels in my presence comment.
  const moodKey = 'notes-mood:' + repo + ':' + issue + ':' + role;
  let myMood = (() => { try { return JSON.parse(localStorage.getItem(moodKey)) || null; } catch { return null; } })();
  const presenceCache = new Map();
  let beating = false, beatAgain = false;
  let hiddenSince = document.visibilityState === 'visible' ? 0 : 1;
  const cacheKey = `room:${repo}:${issue}`;
  // Per role: the same browser may open both links, and a message only decrypts as its sender.
  const outboxKey = OUTBOX + repo + ':' + issue + ':' + role;

  const now = () => Date.now() + clockOffset;
  // "Looking at the page": visible, and not blurred since the last interaction.
  let attention = document.hasFocus() || document.visibilityState === 'visible';
  const focused = () => document.visibilityState === 'visible' && attention && !locked;
  // Which device wrote the shared presence record (see beat). Random, kept on this device only.
  const deviceId = (() => {
    try {
      let id = localStorage.getItem(DEVICE);
      if (!id) localStorage.setItem(DEVICE, id = Math.random().toString(36).slice(2, 10));
      return id;
    } catch { return Math.random().toString(36).slice(2, 10); }
  })();
  const atBottom = () => panel.scrollHeight - panel.scrollTop - panel.clientHeight < 120;
  const nameOf = who => names[who] || (who === role ? '我' : '对方');
  const jump = $('#jump');
  let pinned = true; // user is at (or near) the bottom
  const scrollToBottom = () => { panel.scrollTop = panel.scrollHeight; pinned = true; jump.hidden = true; };
  let readTimer = 0;
  // Following the bottom: a move up by the reader stops it at once (even a few pixels);
  // anything else (keyboard, content growing) keeps the generous 120 px margin.
  let lastTop = panel.scrollTop;
  panel.addEventListener('scroll', () => {
    const up = panel.scrollTop < lastTop - 1;
    lastTop = panel.scrollTop;
    pinned = up ? panel.scrollHeight - panel.scrollTop - panel.clientHeight < 4 : atBottom();
    if (pinned) jump.hidden = true;
    clearTimeout(readTimer);
    readTimer = setTimeout(() => markRead(), 250); // scrolled to a message: now it's read
  }, { passive: true });
  // When the keyboard opens the conversation gets shorter: keep the latest messages in view
  // (or the same spot, if scrolled up) instead of leaving them behind the keyboard.
  let panelHeight = panel.clientHeight;
  new ResizeObserver(() => {
    const next = panel.clientHeight;
    if (next === panelHeight) return;
    if (pinned) panel.scrollTop = panel.scrollHeight;
    else panel.scrollTop += panelHeight - next;
    panelHeight = next;
  }).observe(panel);
  jump.addEventListener('click', scrollToBottom);

  function learnClock(isoTime, startedAt) {
    const server = Date.parse(isoTime);
    if (!Number.isNaN(server) && Date.now() - startedAt < 4000) clockOffset = server - Date.now();
  }

  function updateHeader() {
    const peer = $('#peer');
    if (peer.getAttribute('src') !== avatarOf(other)) peer.src = avatarOf(other);
    peer.hidden = false;
    // Top: their avatar and both people's status. Names are shown in the chat, above the avatars.
    const tagline = $('#tagline');
    const presence = presenceText();
    tagline.textContent = presence || '还没上线过';
    tagline.dataset.online = String(presence.startsWith('在线'));
    // Both here at once: soft ripples around their avatar.
    $('#peer-box').classList.toggle('together', presence.startsWith('在线'));
    tagline.hidden = false;
    // Their mood: the emoji as a badge on their avatar, the words as the top line (tap either to read it whole).
    const theirMood = moodText(otherPresence?.mood);
    const [emoji, words] = theirMood ? moodParts(otherPresence.mood) : ['', ''];
    const badge = $('#peer-mood');
    badge.textContent = emoji;
    badge.hidden = !emoji;
    const seen = $('#seen');
    seen.textContent = words;
    seen.title = theirMood;
    seen.hidden = !words;
    // My own line: my name and how many times I opened the chat today.
    const self = $('#self');
    const mine = myOpens.filter(x => sameDay(x, now())).length;
    const myText = moodText(myMood);
    // The mood goes last: on a narrow screen it is what gets cut (…), never the open count.
    self.textContent = '我' + (mine ? ` · 今天打开 ${mine} 次` : '') + (myText ? ` · ${myText}` : '');
    if (!myText) {
      const hint = document.createElement('span');
      hint.className = 'add-mood';
      hint.textContent = ' · ＋心情';
      self.append(hint);
    }
    self.hidden = false;
    const days = streakDays();
    const tag = $('#streak');
    tag.hidden = !days;
    tag.textContent = `${days}天`;
    tag.setAttribute('aria-label', `已经连续聊天 ${days} 天`);
    // How long until I have to set my mood again: its own small tag, nothing else moves.
    const left = moodLeft(myMood);
    const clock = $('#mood-left');
    clock.hidden = left <= 0;
    clock.textContent = left > 0 ? leftText(left) : '';
    clock.classList.toggle('soon', left > 0 && left < 15 * MINUTE);
    clock.setAttribute('aria-label', `离下次必须更新心情还有 ${clock.textContent}`);
    checkMoodGate();
  }

  // ---------- streak: days in a row that both people sent at least one message ----------
  // One shared calendar for both phones (Tokyo time), so midnight is the same moment for both.
  const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' });
  const dayKey = t => dayFormat.format(t); // YYYY-MM-DD
  const dayGap = (x, y) => Math.round((Date.parse(y) - Date.parse(x)) / 86400000);
  function streakDays() {
    if (!streak.start || !streak.end) return 0;
    // Yesterday still counts: today isn't over yet.
    return dayGap(streak.end, dayKey(now())) <= 1 ? dayGap(streak.start, streak.end) + 1 : 0;
  }
  // At most one small settings write per person per day, after a message is already sent: never on the send path.
  let streakBusy = false;
  function noteStreak(sent) {
    const today = dayKey(now());
    // Two first messages of the day written at the same moment: one write can overwrite the other.
    // A message of mine from today that the record doesn't show puts it back.
    if (!sent && streak[role] !== today) sent = [...messages.values()].some(m => m.from === role && m.complete && dayKey(m.sentAt) === today);
    const mine = sent && streak[role] !== today;
    const unfinished = streak.a === today && streak.b === today && streak.end !== today; // both wrote at once
    if (streakBusy || !(mine || unfinished)) return;
    streakBusy = true;
    saveConfig(config => {
      const s = { ...(config.streak || {}) };
      if (sent) s[role] = today;
      if (s[role] === today && s[other] === today && s.end !== today) {
        if (s.start && s.end && dayGap(s.end, today) === 1) s.end = today;
        else { s.start = today; s.end = today; }
      }
      return { streak: s };
    }).catch(() => {}).finally(() => { streakBusy = false; });
  }
  $('#streak').addEventListener('click', () => {
    const days = streakDays();
    if (!days) return;
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'popover settings';
    const line = document.createElement('p');
    line.className = 'mood-full';
    line.textContent = `已经连续聊天 ${days} 天`;
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = streak.end === dayKey(now()) ? `从 ${Number(streak.start.slice(5, 7))}月${Number(streak.start.slice(8))}日 开始，今天也算上了` : '今天两个人都发一句，就能接上';
    menu.append(line, note);
    placeMenu(menu, $('#streak'), false);
  });

  // ---------- presence (last online, opens today) ----------

  const sameDay = (x, y) => new Date(x).toDateString() === new Date(y).toDateString();

  const moodParts = mood => [typeof mood.e === 'string' ? mood.e.slice(0, 16) : '', typeof mood.t === 'string' ? mood.t.slice(0, 10) : ''];

  // A mood shows while it lasts: 24 hours, or until cleared when kept.
  function moodText(mood) {
    if (!mood || typeof mood !== 'object' || (mood.until && now() > mood.until)) return '';
    return moodParts(mood).filter(Boolean).join(' ');
  }

  // Every 3 hours each person has to set their mood again before the chat shows (and before typing).
  const MOOD_EVERY = 3 * HOUR;
  const moodDue = () => !moodText(myMood) || !Number.isFinite(myMood.at) || now() - myMood.at >= MOOD_EVERY;
  const moodGate = $('#mood-gate');
  const moodLeft = mood => moodText(mood) && Number.isFinite(mood.at) ? mood.at + MOOD_EVERY - now() : 0;
  const leftText = ms => ms >= HOUR ? `${Math.floor(ms / HOUR)}:${String(Math.floor(ms % HOUR / MINUTE)).padStart(2, '0')}` : `${Math.max(1, Math.ceil(ms / MINUTE))}分`;
  // Tap the clock: both people's time left.
  $('#mood-left').addEventListener('click', () => {
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'popover settings';
    const row = (who, mood) => {
      const line = document.createElement('p');
      line.className = 'mood-full';
      const left = moodLeft(mood);
      line.textContent = `${who}：` + (left > 0 ? `还剩 ${leftText(left)}` : '该更新心情了');
      return line;
    };
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = '每 3 小时要更新一次心情，到时间聊天会先被盖住。';
    menu.append(row('我', myMood), row(nameOf(other), otherPresence?.mood), note);
    placeMenu(menu, $('#mood-left'), true);
  });
  let gateTimer = 0;
  function checkMoodGate() {
    const due = moodDue();
    clearTimeout(gateTimer);
    if (!due) gateTimer = setTimeout(updateHeader, Math.min(myMood.at + MOOD_EVERY - now() + 300, 60 * MINUTE)); // on time, not up to 30 s late
    if (moodGate.hidden === !due) return;
    moodGate.hidden = !due;
    document.body.classList.toggle('mood-due', due);
    form.inert = due;
    if (due) { if (document.activeElement === draft) draft.blur(); }
    else {
      markRead(); // the chat is back in view
      if (focused() && !matchMedia('(pointer: coarse)').matches) draft.focus({ preventScroll: true }); // computer: carry on typing
    }
    if (myOpensLoaded) beat(false); // whether the chat can be seen changed: tell the notify check
  }
  moodGate.querySelector('button').addEventListener('click', openMood);

  function setMood(mood) {
    myMood = mood || { at: now() }; // a cleared mood keeps its time, so my other phone clears too
    try { localStorage.setItem(moodKey, JSON.stringify(myMood)); } catch {}
    updateHeader();
    render();
    beat(false); // out now, not at the next heartbeat
    checkMoodGate();
  }

  const MOODS = ['😊', '🥰', '😴', '🍜', '💼', '📚', '🏃', '🎮', '🎧', '🛀', '✈️', '🤒', '😭', '😡', '🤔', '🫠', '🥳', '💤'];
  function openMood() {
    closeMenu();
    const current = moodText(myMood) ? myMood : null;
    let emoji = current?.e || '', keep = Boolean(current && !current.until);
    menu = document.createElement('div');
    menu.className = 'popover settings mood-picker';
    menu.style.width = 'min(19rem, calc(100% - 16px))';
    const grid = document.createElement('div');
    grid.className = 'mood-grid';
    const buttons = MOODS.map(value => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = value;
      button.addEventListener('click', () => { emoji = emoji === value ? '' : value; paint(); });
      return button;
    });
    grid.append(...buttons);
    const input = document.createElement('input');
    input.maxLength = 10;
    input.placeholder = '说一句（可不填，最多 10 个字）';
    input.value = current?.t || '';
    const choice = (label, value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice';
      button.textContent = label;
      button.addEventListener('click', () => { keep = value; paint(); });
      return button;
    };
    const day = choice('24 小时后消失', false), always = choice('一直显示', true);
    const paint = () => {
      buttons.forEach(b => b.setAttribute('aria-pressed', String(b.textContent === emoji)));
      day.setAttribute('aria-pressed', String(!keep));
      always.setAttribute('aria-pressed', String(keep));
    };
    const durations = document.createElement('div');
    durations.className = 'row';
    durations.append(day, always);
    const save = document.createElement('button');
    save.type = 'button';
    save.textContent = '保存';
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = '对方会在聊天顶部看到，双方聊天里也会出现一行提醒。每 3 小时要更新一次。';
    // A mood has to be there (every 3 hours), so there is no "clear": saving needs an emoji or a few words.
    save.addEventListener('click', () => {
      const text = input.value.trim().slice(0, 10);
      if (!emoji && !text) { note.textContent = '选一个表情，或者写一句'; return; }
      closeMenu();
      setMood({ e: emoji, t: text, until: keep ? 0 : now() + 24 * HOUR, at: now() });
    });
    const actions = document.createElement('div');
    actions.className = 'row';
    actions.append(save);
    menu.append(grid, input, durations, actions, note);
    paint();
    placeMenu(menu, $('#self'), false);
  }
  $('#self').addEventListener('click', openMood);
  // Their mood can be cut short on a narrow screen: tap it to read all of it.
  function showTheirMood() {
    const mood = otherPresence?.mood, text = moodText(mood);
    if (!text) return;
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'popover settings';
    const line = document.createElement('p');
    line.className = 'mood-full';
    line.textContent = `${nameOf(other)}：${text}`;
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = mood.until ? `${timeOf(mood.at)} 设置，${remaining(mood.until).replace('消失', '自动消失')}` : `${timeOf(mood.at)} 设置`;
    const answer = document.createElement('button');
    answer.type = 'button';
    answer.className = 'choice';
    answer.textContent = '回复这条心情';
    answer.addEventListener('click', () => { closeMenu(); setMoodReply(text); });
    menu.append(line, note, answer);
    placeMenu(menu, $('#seen').hidden ? $('#peer-box') : $('#seen'), false);
  }
  $('#seen').addEventListener('click', showTheirMood);
  $('#peer-mood').addEventListener('click', showTheirMood);

  function presenceText() {
    const p = otherPresence;
    if (!p) return '';
    const t = now();
    const ago = t - p.seen;
    let seen;
    if (p.on && ago < ONLINE_WINDOW) seen = '在线';
    else if (ago < MINUTE) seen = '刚刚在线';
    else if (ago < HOUR) seen = Math.floor(ago / MINUTE) + ' 分钟前在线';
    else seen = (dayOf(p.seen) === '今天' ? '' : dayOf(p.seen) + ' ') + timeOf(p.seen) + ' 在线';
    const opens = p.opens.filter(x => sameDay(x, t)).length;
    return seen + ` · 今天打开 ${opens} 次`;
  }

  function parsePresence(body) {
    if (typeof body !== 'string' || !body.startsWith(PRESENCE)) return null;
    const newline = body.indexOf('\n');
    try {
      const meta = JSON.parse(body.slice(PRESENCE.length, newline));
      if (meta.f !== 'a' && meta.f !== 'b') return null;
      return { f: meta.f, o: meta.o, d: meta.d, cipher: body.slice(newline + 1).trim() };
    } catch { return null; }
  }

  async function openPresence(c) {
    const cacheId = c.id + ':' + c.raw.updated_at;
    if (!presenceCache.has(cacheId)) {
      presenceCache.set(cacheId, decryptJson(key, 'pc1p|' + c.presence.f, c.presence.cipher).catch(() => null));
    }
    return presenceCache.get(cacheId);
  }

  // fromServer: false when reading this device's cache, which can be days old. Its copy of my open
  // times must not be trusted, or the next heartbeat would overwrite the newer list on the server.
  async function readPresence(fromServer = true) {
    const mine = [], theirs = [];
    for (const c of comments.values()) {
      if (c.presence?.f === role) mine.push(c);
      else if (c.presence?.f === other) theirs.push(c);
    }
    const newest = list => list.sort((x, y) => y.updated - x.updated)[0];
    const myLatest = newest(mine);
    if (myLatest && fromServer) {
      myPresence = myLatest.id;
      // Two tabs or devices may each have made one: keep their opens, then keep only the newest comment.
      for (const c of mine) {
        const data = await openPresence(c);
        if (Array.isArray(data?.opens)) myOpens = [...new Set([...data.opens.filter(Number.isFinite), ...myOpens])].sort((a, b) => a - b);
        // Set on another phone more recently: take it (a cleared mood is just { at }).
        if (data?.mood && typeof data.mood === 'object' && data.mood.at > (myMood?.at || 0)) {
          myMood = data.mood;
          try { localStorage.setItem(moodKey, JSON.stringify(myMood)); } catch {}
          render();
        }
      }
      for (const extra of mine.slice(1)) deleteComment(extra.id).catch(() => {});
      // My other device just marked me away while I'm looking here: say I'm here again.
      if (myLatest.presence.o === 0 && myLatest.presence.d && myLatest.presence.d !== deviceId && focused()) beat(false);
    }
    if (fromServer) myOpensLoaded = true;
    const latest = newest(theirs);
    if (latest) {
      const data = await openPresence(latest);
      if (data) {
        const before = otherPresence?.mood?.at;
        otherPresence = { seen: latest.updated, on: !!data.on, opens: Array.isArray(data.opens) ? data.opens.filter(Number.isFinite) : [], mood: data.mood || null };
        if (otherPresence.mood?.at !== before) render(); // their new mood shows as a line in the chat
      }
    }
    updateHeader();
  }

  async function beat(opened) {
    if (opened) { myOpens.push(now()); updateHeader(); }
    if (!myOpensLoaded) return; // first sync not done yet; it beats right after
    if (beating) { beatAgain = true; return; }
    beating = true;
    try {
      const t = now();
      myOpens = myOpens.filter(x => t - x < 48 * HOUR).slice(-100);
      // Looking at the chat: on screen and in front. A computer's tab stays "visible" behind other
      // windows; counting that as looking would skip the pushes to the phone.
      const on = focused();
      // Looking = the chat itself is visible: behind the mood gate the page is open (still shown online)
      // but nothing can be read, so the phone must still get its push.
      const looking = on && !moodDue();
      // Same person on two devices (computer + phone) shares one record: leaving one must not
      // mark them away while the other, beating within the last minute, is still open.
      const shared = myPresence && comments.get(myPresence);
      if (!on && shared?.presence?.o === 1 && shared.presence.d && shared.presence.d !== deviceId && Date.now() - shared.updated < 65_000) return;
      // o: looking at the chat right now (plain, so the notify workflow can skip pushing to someone who is).
      const body = PRESENCE + JSON.stringify({ f: role, o: looking ? 1 : 0, d: deviceId }) + '\n' + await encryptJson(key, 'pc1p|' + role, { on, opens: myOpens, mood: myMood });
      let data = null;
      if (myPresence) {
        try {
          ({ data } = await api('PATCH', `${base}/comments/${myPresence}`, { body }));
        } catch (error) {
          if (error.status !== 404) throw error;
          comments.delete(myPresence);
          myPresence = null;
        }
      }
      if (!data) {
        ({ data } = await api('POST', `${base}/${issue}/comments`, { body }));
        myPresence = data.id;
        issueEtag = null;
      }
      store(data);
      if (commentCount >= 0) commentCount = Math.max(commentCount, comments.size);
      saveCache();
    } catch {} finally {
      beating = false;
      if (beatAgain) { beatAgain = false; beat(false); }
    }
  }

  // ---------- GitHub sync ----------

  function store(raw) {
    const parsed = parseBody(raw.body);
    comments.set(raw.id, {
      id: raw.id,
      meta: parsed?.meta ?? null,
      presence: parsed ? null : parsePresence(raw.body),
      cipher: parsed?.cipher ?? '',
      created: Date.parse(raw.created_at),
      updated: Date.parse(raw.updated_at),
      raw,
    });
    if (!maxUpdated || raw.updated_at > maxUpdated) maxUpdated = raw.updated_at;
  }

  async function fetchFull() {
    const asked = new Map([...comments].map(([id, c]) => [id, c.raw.updated_at])); // see reconcile()
    const all = [];
    for (let page = 1; ; page++) {
      const { data } = await api('GET', `${base}/${issue}/comments?per_page=100&page=${page}`, null, {}, 60000); // images make this big: give slow links time
      all.push(...data);
      if (data.length < 100) break;
    }
    const listed = new Set(all.map(raw => raw.id));
    for (const [id, updated] of asked) if (!listed.has(id) && comments.get(id)?.raw.updated_at === updated) comments.delete(id);
    for (const raw of all) if (!(comments.get(raw.id)?.raw.updated_at > raw.updated_at)) store(raw);
    sinceState = { url: '', etag: null };
  }

  // Only comments created or edited since the newest one we have. 304s are free.
  // New and changed comments, a few at a time: a text never waits behind a big picture that came after it,
  // and each page is shown as soon as it arrives.
  const SINCE_PAGE = 8;
  async function fetchSince() {
    if (!maxUpdated) return false;
    const before = maxUpdated;
    const since = new Date(Date.parse(maxUpdated) - 3000).toISOString().replace(/\.\d+Z$/, 'Z');
    let changed = false;
    for (let page = 1; ; page++) {
      const url = `${base}/${issue}/comments?per_page=${SINCE_PAGE}&page=${page}&since=${since}`;
      const headers = page === 1 && sinceState.url === url && sinceState.etag ? { 'If-None-Match': sinceState.etag } : {};
      let result;
      try {
        result = await api('GET', url, null, headers, 8000); // gives up only when nothing arrives for 8 s
      } catch (error) {
        if (page === 1) throw error;
        maxUpdated = before; // ask again from the same point next round; what arrived is kept
        return changed;
      }
      if (page === 1) {
        if (result.status === 304) {
          if (!sinceState.full) return changed;
          continue; // first page unchanged but full: newer comments would be on the next page
        }
        sinceState = { url, etag: result.headers.get('ETag'), full: result.data.length >= SINCE_PAGE };
      }
      let fresh = false;
      for (const raw of result.data) {
        const known = comments.get(raw.id);
        if (!known || known.raw.updated_at !== raw.updated_at || known.raw.body !== raw.body) fresh = true;
        store(raw);
      }
      changed ||= fresh;
      if (result.data.length < SINCE_PAGE) return changed;
      if (page * SINCE_PAGE >= 100) { needFull = true; return changed; }
      if (fresh) { await rebuild(); render(); markRead(); } // show this page while the next one loads
    }
  }

  // The issue itself: comment count (to notice deletions) and the encrypted nicknames.
  // Room state (comment count for deletions, nicknames, avatars) in the background, never blocking new messages:
  // every 5 s while chatting, less often otherwise.
  let roomBusy = false, lastRoom = 0, countMismatch = 0;
  function checkRoom() {
    const every = now() - lastActivity < MINUTE ? 5000 : 10000;
    if (roomBusy || now() - lastRoom < every) return;
    roomBusy = true;
    lastRoom = now();
    fetchIssue()
      .then(() => {
        countMismatch = commentCount >= 0 && commentCount !== comments.size ? countMismatch + 1 : 0;
        if (countMismatch === 1) lastRoom = 0; // confirm on the very next round (a recall shows up within seconds)
      })
      .catch(() => {})
      .finally(() => { roomBusy = false; });
  }

  async function fetchIssue() {
    const result = await api('GET', `${base}/${issue}`, null, issueEtag ? { 'If-None-Match': issueEtag } : {}, 8000);
    if (result.status === 304) return;
    issueEtag = result.headers.get('ETag');
    commentCount = result.data.comments;
    if (result.data.body !== issueBody) {
      issueBody = result.data.body || '';
      await loadConfig();
    }
  }

  async function loadConfig() {
    const at = issueBody.indexOf(CONFIG_MARK);
    if (at < 0) return;
    try {
      const config = await decryptJson(key, 'pc1cfg', issueBody.slice(at + CONFIG_MARK.length).trim());
      names = { a: String(config.names?.a || '').slice(0, 30), b: String(config.names?.b || '').slice(0, 30) };
      avatars = { a: String(config.avatars?.a || ''), b: String(config.avatars?.b || '') };
      stickerIssues = { a: Number(config.stickerIssues?.a) || 0, b: Number(config.stickerIssues?.b) || 0 };
      streak = config.streak && typeof config.streak === 'object' ? config.streak : {};
      updateHeader();
      noteStreak(false);
      for (const view of views.values()) view.sig = '';
      render();
    } catch {}
  }

  // ---------- push notifications ----------
  // Each phone that turns them on stores its push address, sealed for the notify workflow,
  // on a "pc1push" line of the issue body (outside the encrypted settings, which the workflow can't read).
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const b64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

  async function sealForWorkflow(text) {
    const theirs = await crypto.subtle.importKey('raw', unb64u(PUSH_SEAL), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256);
    const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('pc1push') }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(text)));
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey));
    return b64u(new Uint8Array([...pub, ...iv, ...sealed]));
  }

  const pushIdOf = async endpoint => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)))).slice(0, 12);

  // Read the issue body fresh, change this role's push addresses, write it back (settings untouched).
  async function savePush(change) {
    const { data } = await api('GET', `${base}/${issue}`);
    const [prefix, sealed] = (data.body || '').split(CONFIG_MARK);
    const lines = prefix.trimEnd().split('\n');
    const at = lines.findIndex(line => line.startsWith(PUSH_MARK));
    let push = {};
    if (at >= 0) { try { push = JSON.parse(lines[at].slice(PUSH_MARK.length)) || {}; } catch {} }
    push[role] = change({ ...(push[role] || {}) });
    const line = PUSH_MARK + JSON.stringify(push);
    if (at >= 0) lines[at] = line; else lines.push(line);
    const head = lines.filter(Boolean).join('\n').trim() || 'Encrypted data. Do not edit.';
    const body = sealed === undefined ? head : head + '\n\n' + CONFIG_MARK + sealed.trim();
    await api('PATCH', `${base}/${issue}`, { body });
    issueBody = body;
    issueEtag = null;
  }

  async function storeSubscription(subscription) {
    const id = await pushIdOf(subscription.endpoint);
    const sealed = await sealForWorkflow(JSON.stringify(subscription.toJSON()));
    await savePush(mine => {
      mine[id] = sealed;
      const ids = Object.keys(mine);
      for (const old of ids.slice(0, Math.max(0, ids.length - 3))) if (old !== id) delete mine[old]; // at most 3 phones
      return mine;
    });
    localStorage.setItem(PUSH_ID, id);
  }

  async function enablePush() {
    if (!standalone()) { showError('请先把聊天添加到主屏幕，从主屏幕图标打开后再开启通知'); return; }
    try {
      const permission = await Notification.requestPermission(); // must be the first await: iPhone only asks inside a tap
      if (permission !== 'granted') { showError('通知没有被允许：可以在 设置 → 通知 里找到这个 App 打开'); return; }
      setStatus('正在开启通知…', 'warn');
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription()
        || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(PUSH_VAPID) });
      await storeSubscription(subscription);
      setStatus('通知已开启', 'ok');
    } catch {
      setStatus('', 'ok');
      showError('开启通知失败，稍后再试一次');
    }
  }

  async function disablePush() {
    try {
      const id = localStorage.getItem(PUSH_ID);
      localStorage.removeItem(PUSH_ID);
      const registration = await navigator.serviceWorker.ready;
      await (await registration.pushManager.getSubscription())?.unsubscribe();
      if (localStorage.getItem(BADGE)) { localStorage.removeItem(BADGE); await writeBadge({ on: false, n: 0 }); navigator.clearAppBadge?.().catch(() => {}); }
      if (id) await savePush(mine => { delete mine[id]; return mine; }); // last: the only step that needs the network
      setStatus('通知已关闭', 'ok');
    } catch {
      showError('关闭通知失败，稍后再试一次');
    }
  }

  // Home-screen icon badge: the service worker counts pushes while the app is closed.
  // The setting lives in a cache entry because the service worker can't read localStorage.
  const badgeSupported = () => pushSupported() && 'setAppBadge' in navigator;
  const writeBadge = async state => (await caches.open(BADGE)).put('badge', new Response(JSON.stringify(state)));

  async function toggleBadge(on) {
    if (on && !(localStorage.getItem(PUSH_ID) && Notification.permission === 'granted')) {
      await enablePush(); // the icon badge rides on notifications: iPhone only wakes the app for a push
      if (!localStorage.getItem(PUSH_ID)) return;
    }
    try {
      await writeBadge({ on, n: 0 });
      on ? localStorage.setItem(BADGE, '1') : localStorage.removeItem(BADGE);
      navigator.clearAppBadge?.().catch(() => {});
      setStatus(on ? '图标角标已开启' : '图标角标已关闭', 'ok');
    } catch {
      showError('设置失败，稍后再试一次');
    }
  }

  // On every open: clear shown notifications and the icon badge, and re-register if the phone's push address changed.
  async function refreshPush() {
    if (!pushSupported()) return;
    try {
      if (localStorage.getItem(BADGE)) { navigator.clearAppBadge?.().catch(() => {}); writeBadge({ on: true, n: 0 }).catch(() => {}); }
      const registration = await navigator.serviceWorker.ready;
      (await registration.getNotifications?.())?.forEach(n => n.close());
      if (!localStorage.getItem(PUSH_ID) || Notification.permission !== 'granted') return;
      const subscription = await registration.pushManager.getSubscription()
        || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(PUSH_VAPID) });
      if (await pushIdOf(subscription.endpoint) !== localStorage.getItem(PUSH_ID)) await storeSubscription(subscription);
    } catch {}
  }

  // Shared settings (nicknames, avatars): read the latest, change only what's given, write back.
  async function saveConfig(patch) {
    const { data } = await api('GET', `${base}/${issue}`);
    const [prefix, sealed] = (data.body || '').split(CONFIG_MARK);
    let config = {};
    if (sealed) config = await decryptJson(key, 'pc1cfg', sealed.trim()); // unreadable: stop rather than overwrite with empty settings
    if (typeof patch === 'function') patch = patch(config); // a change that depends on what's there now
    config = { ...config, ...patch };
    const body = (prefix.trimEnd() || 'Encrypted data. Do not edit.') + '\n\n' + CONFIG_MARK + await encryptJson(key, 'pc1cfg', config);
    await api('PATCH', `${base}/${issue}`, { body });
    issueBody = body;
    issueEtag = null;
    if (patch.names) names = patch.names;
    if (patch.avatars) avatars = { a: patch.avatars.a || '', b: patch.avatars.b || '' };
    stickerIssues = { a: Number(config.stickerIssues?.a) || 0, b: Number(config.stickerIssues?.b) || 0 };
    streak = config.streak || {};
    updateHeader();
    if (!patch.names && !patch.avatars) return; // nothing on the bubbles changed: no redraw
    for (const view of views.values()) { view.sig = ''; view.avatarSrc = ''; }
    render();
  }
  const saveNames = next => saveConfig({ names: next });

  async function sync() {
    let changed = false;
    if (needFull && !catching) { // (the catch-up may already be fetching everything)
      await fetchFull();
      await fetchIssue();
      needFull = false;
      changed = true;
    } else {
      // Only the new-messages request is on the path to the screen; the room check runs beside it.
      checkRoom();
      changed = await fetchSince();
    }
    if (changed || firstLoad || !myOpensLoaded) {
      if (changed || firstLoad) await rebuild();
      await readPresence().catch(() => {}); // local: decrypts the presence comments we already have
      render(); // on screen now: new messages never wait for the slow catch-up below
      markRead(); // the same for read receipts
    }
    catchUp();
  }

  // Slow catch-up, only when something looks off. It runs beside the polling, never in its way:
  // a picture piece that takes long to re-read (slow link) must not hold up the next new message.
  let catching = false;
  async function catchUp() {
    if (catching) return;
    catching = true;
    try {
      let more = false;
      if (needFull) {
        await fetchFull();
        needFull = false;
        more = true;
      } else if (countMismatch >= 2) {
        // Seen on two room checks in a row, so not just one request overtaking the other.
        countMismatch = 0;
        more = await reconcile().then(
          found => { commentCount = comments.size; return found; }, // the id list is the server's truth
          async () => { await fetchFull(); return true; },
        );
      } else more = await fetchMissing();
      if (more) {
        await rebuild();
        await readPresence().catch(() => {});
        render();
        markRead();
      }
    } catch {} finally {
      catching = false;
    }
  }

  // The comment count changed in a way `since` can't explain (a deletion, or a piece we missed).
  // Ask GraphQL for just the ids (a few KB) instead of downloading every message again (MBs with images),
  // then fetch only the comments we don't have.
  // Every comment id on an issue with its last change time: a few KB, no message bodies.
  async function commentIds(number) {
    const [owner, name] = repo.split('/');
    const query = 'query($o:String!,$n:String!,$i:Int!,$c:String){repository(owner:$o,name:$n){issue(number:$i){comments(first:100,after:$c){pageInfo{hasNextPage endCursor}nodes{databaseId updatedAt}}}}}';
    const server = new Map();
    let cursor = null;
    for (;;) {
      const { data } = await api('POST', '/graphql', { query, variables: { o: owner, n: name, i: Number(number), c: cursor } }, {}, 30000);
      const page = data?.data?.repository?.issue?.comments;
      if (!page) throw new Error('graphql');
      for (const node of page.nodes) server.set(node.databaseId, node.updatedAt);
      if (!page.pageInfo.hasNextPage) break;
      cursor = page.pageInfo.endCursor;
    }
    return server;
  }

  async function reconcile() {
    // Only comments we already had when asking can be judged gone: one that arrives while the
    // answer is on its way (polling runs beside this) is newer than the list, not deleted.
    const asked = new Map([...comments].map(([id, c]) => [id, c.raw.updated_at]));
    const server = await commentIds(issue);
    let changed = false;
    for (const [id, updated] of asked) if (!server.has(id) && comments.get(id)?.raw.updated_at === updated) { comments.delete(id); changed = true; }
    const wanted = [...server].filter(([id, updated]) => comments.get(id)?.raw.updated_at !== updated).map(([id]) => id);
    if (wanted.length > 40) throw new Error('too many');
    const fetched = await Promise.all(wanted.map(id => api('GET', `${base}/comments/${id}`, null, {}, 30000).then(r => r.data, e => { if (e.status === 404) return null; throw e; })));
    for (const raw of fetched) if (raw) { store(raw); changed = true; }
    if (changed) saveCache();
    return changed;
  }

  // An image comes in pieces; a piece the list API showed late can slip past `since`.
  // While one is missing, re-read only the comments from that image on, every 15 seconds.
  async function fetchMissing() {
    const missing = [...messages.values()].filter(m => !m.complete && !m.stale);
    if (!missing.length || now() - lastHeal < 15000) return false;
    lastHeal = now();
    const since = new Date(Math.min(...missing.map(m => m.sentAt)) - 10000).toISOString().replace(/\.\d+Z$/, 'Z');
    let changed = false;
    for (let page = 1; ; page++) {
      const { data } = await api('GET', `${base}/${issue}/comments?per_page=100&since=${since}&page=${page}`, null, {}, 60000);
      for (const raw of data) {
        if (comments.get(raw.id)?.raw.updated_at !== raw.updated_at) changed = true;
        store(raw);
      }
      if (data.length < 100) break;
    }
    return changed;
  }

  async function poll() {
    clearTimeout(pollTimer);
    if (syncing) return;
    if (rateUntil > Date.now()) { schedule(); return; } // GitHub asked us to wait: coming back to the window doesn't skip that
    syncing = true;
    try {
      await sync();
      if (!resumed) { resumed = true; resumeOutbox().catch(() => {}); }
      failures = 0;
      setStatus('', 'ok');
      if (sweep()) render();
      markRead();
    } catch (error) {
      failures++;
      if (error.retryAfter) {
        rateUntil = Date.now() + Math.min(error.retryAfter, 60 * MINUTE);
        setStatus('GitHub 暂时限流，稍后自动恢复', 'warn');
        schedule(); // waits until GitHub says it's fine again
        return;
      }
      if (error.status === 401) {
        setStatus('令牌失效', 'error');
        showEmpty('GitHub 令牌已失效或被删除', '请让管理者在 setup 页面生成新链接。');
        form.hidden = true;
        return;
      }
      if (error.status === 404 || (error.status === 403 && !/rate limit/i.test(error.message))) {
        setStatus('无法打开', 'error');
        showEmpty('找不到聊天，或令牌没有权限', '请让管理者检查令牌权限（Issues 读写），或重新生成链接。');
        form.hidden = true;
        return;
      }
      setStatus(failures > 2 ? '连接中断，重试中' : '正在连接', 'warn');
    } finally {
      syncing = false;
    }
    schedule();
  }

  let rateUntil = 0; // GitHub asked us to wait until then
  function schedule() {
    clearTimeout(pollTimer);
    if (rateUntil > Date.now()) { pollTimer = setTimeout(poll, rateUntil - Date.now() + 500); return; }
    const active = focused() && now() - lastActivity < MINUTE;
    const delay = active ? POLL_ACTIVE : focused() ? POLL_FOCUSED : document.visibilityState === 'visible' ? POLL_VISIBLE : POLL_HIDDEN;
    // After a failure, back off gently: while the page is open, never wait more than 5 s to try again.
    const cap = document.visibilityState === 'visible' ? 5000 : 60000;
    pollTimer = setTimeout(poll, failures ? Math.min(Math.max(delay, 1000) * 2 ** (failures - 1), cap) : delay);
  }

  function deleteComment(id) {
    comments.delete(id);
    saveCache();
    if (commentCount > 0) commentCount--;
    issueEtag = null;
    if (deleting.has(id)) return Promise.resolve();
    deleting.add(id);
    return api('DELETE', `${base}/comments/${id}`)
      .catch(error => { if (error.status !== 404) throw error; })
      .finally(() => deleting.delete(id));
  }

  // ---------- messages ----------

  // Encrypted comments are kept on this device so the chat opens instantly; still ciphertext, still expiring.
  function saveCache() {
    clearTimeout(saveTimer);
    if (leaving) return;
    saveTimer = setTimeout(() => {
      if (leaving) return;
      const list = [...comments.values()].filter(c => c.meta || c.presence).map(({ raw }) => ({
        id: raw.id, body: raw.body, created_at: raw.created_at, updated_at: raw.updated_at,
      }));
      cacheSet(cacheKey, { v: 1, comments: list, issueBody }).catch(() => {});
    }, 400);
  }

  async function loadCache() {
    const cached = await cacheGet(cacheKey).catch(() => null);
    if (!cached || cached.v !== 1 || !Array.isArray(cached.comments)) return false;
    for (const raw of cached.comments) store(raw);
    issueBody = cached.issueBody || '';
    await loadConfig();
    needFull = false;
    await rebuild();
    await readPresence(false).catch(() => {});
    return true;
  }

  // Group comments into messages: a long message (image) is split over several comments sharing meta.g.
  async function rebuild() {
    const groups = new Map();
    const pendingGroups = new Set([...pending.values()].map(p => p.g));
    for (const c of comments.values()) {
      if (!c.meta) continue;
      const groupKey = c.meta.g ? 'g' + c.meta.g : 'c' + c.id;
      if (c.meta.g && pendingGroups.has(c.meta.g)) continue;
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(c);
    }

    const seen = new Set();
    for (const [groupKey, all] of groups) {
      // A retry after a timed-out upload can store the same piece twice: keep the first, drop the rest.
      all.sort((x, y) => (x.meta.i || 0) - (y.meta.i || 0) || x.id - y.id);
      const parts = all.filter((p, index) => !index || (p.meta.i || 0) !== (all[index - 1].meta.i || 0));
      for (const extra of all) if (!parts.includes(extra)) deleteComment(extra.id).catch(() => {});
      const head = parts.find(p => !p.meta.i) || parts[0];
      const total = head.meta.n || 1;
      const complete = parts.length === total && parts.every((p, index) => (p.meta.i || 0) === index);
      const expires = expiresAt(head.raw, head.meta);
      if (expires <= now()) {
        parts.forEach(p => deleteComment(p.id).catch(() => {}));
        continue;
      }
      seen.add(groupKey);
      const message = messages.get(groupKey) || { key: groupKey };
      Object.assign(message, {
        ids: parts.map(p => p.id),
        from: head.meta.f,
        sentAt: head.created,
        readAt: head.meta.r || null,
        expiresAt: expires,
        complete,
        stale: !complete && now() - head.created > 10 * MINUTE,
      });
      if (complete && !message.payload && !message.broken) {
        const cipher = parts.map(p => p.cipher).join('');
        const cacheKey = groupKey + ':' + cipher.length;
        if (!payloadCache.has(cacheKey)) payloadCache.set(cacheKey, await openPayload(head.meta, cipher));
        const opened = payloadCache.get(cacheKey);
        message.payload = opened;
        message.broken = !opened;
      }
      if (head.meta.t && !message.thumb) message.thumb = await decryptJson(key, 'pc1t', head.meta.t).catch(() => null);
      message.reactions = head.meta.x ? await openReactions(head.meta.x) : {};
      messages.set(groupKey, message);

    }
    for (const groupKey of [...messages.keys()]) if (!seen.has(groupKey)) messages.delete(groupKey);
    // Decrypted pictures leave memory with their message (recalled, expired).
    for (const cacheKey of payloadCache.keys()) if (!messages.has(cacheKey.slice(0, cacheKey.lastIndexOf(':')))) payloadCache.delete(cacheKey);
    for (const message of messages.values()) lastActivity = Math.max(lastActivity, message.sentAt || 0, message.readAt || 0);
    firstLoad = false;
    saveCache();
  }

  async function openPayload(meta, cipher) {
    try {
      const { header, data } = unpackPayload(await decryptBytes(key, 'pc1|' + meta.f, cipher));
      const payload = { text: typeof header.text === 'string' ? header.text : '', reply: header.reply || null };
      if (header.img && data.length) payload.img = { blob: new Blob([data], { type: header.img.type || 'image/jpeg' }), w: header.img.w, h: header.img.h };
      if (payload.img && typeof header.img.poster === 'string' && header.img.poster.startsWith('data:image/jpeg')) payload.img.poster = header.img.poster;
      if (payload.img && header.swap === 1) payload.swap = true;
      if (payload.img && header.sticker === 1) payload.sticker = true;
      return payload;
    } catch {
      return null;
    }
  }

  async function openReactions(cipher) {
    if (reactionCache.size > 200) reactionCache.clear(); // old reactions add up while the app stays open
    if (!reactionCache.has(cipher)) reactionCache.set(cipher, await decryptJson(key, 'pc1x', cipher).catch(() => ({})));
    return reactionCache.get(cipher);
  }

  function sweep() {
    let removed = false;
    for (const message of messages.values()) {
      if (message.expiresAt <= now()) {
        message.ids.forEach(id => deleteComment(id).catch(() => {}));
        messages.delete(message.key);
        removed = true;
      }
    }
    return removed;
  }

  function bodyFor(comment, meta) {
    return formatBody(meta, comment.cipher);
  }

  // Read receipts: the reader stamps meta.r (ms) on the message's first piece only. An image's other
  // pieces are large; rewriting them would upload the whole picture again over a slow link.
  // Expiry (here and in the cleanup workflow) follows the first piece.
  // Read = actually seen: the window is in front and the bubble is on screen. Reading here starts the
  // 3-hour countdown, so a new message below while you're scrolled up stays unread until you get to it.
  function onScreen(message) {
    const li = views.get(message.key)?.li;
    if (!li?.isConnected) return false;
    const box = li.getBoundingClientRect(), area = panel.getBoundingClientRect();
    return box.bottom > area.top + 8 && box.top < area.bottom - 8;
  }

  function markRead() {
    if (!focused() || !veil.hidden || fullScreenPicture() || moodDue()) return; // a full-screen picture or the mood gate covers the chat
    for (const message of messages.values()) {
      if (message.from !== other || !message.complete || message.marking || message.readAt) continue;
      if (!onScreen(message)) continue;
      const head = comments.get(message.ids[0]);
      if (!head?.meta || head.meta.r) continue;
      const stamp = Math.round(now());
      message.marking = true;
      const startedAt = Date.now();
      api('PATCH', `${base}/comments/${head.id}`, { body: bodyFor(head, { ...head.meta, r: stamp }) })
        .then(({ data }) => {
          learnClock(data.updated_at, startedAt);
          store(data);
          message.readAt = stamp;
          message.expiresAt = stamp + READ_TTL;
          render();
        })
        .catch(() => {})
        .finally(() => { message.marking = false; });
    }
  }

  async function react(message, emoji) {
    const headId = message.ids[0];
    if (busyIds.has(headId)) return;
    busyIds.add(headId);
    try {
      const { data: fresh } = await api('GET', `${base}/comments/${headId}`);
      const parsed = parseBody(fresh.body);
      if (!parsed) return;
      const current = parsed.meta.x ? await openReactions(parsed.meta.x) : {};
      const next = { ...current };
      if (next[role] === emoji) delete next[role];
      else next[role] = emoji;
      const meta = { ...parsed.meta };
      if (Object.keys(next).length) meta.x = await encryptJson(key, 'pc1x', next);
      else delete meta.x;
      const { data } = await api('PATCH', `${base}/comments/${headId}`, { body: formatBody(meta, parsed.cipher) });
      store(data);
      message.reactions = next;
      render();
    } catch {
      showError('回应失败，请稍后再试');
    } finally {
      busyIds.delete(headId);
    }
  }

  async function recall(message) {
    messages.delete(message.key);
    render();
    try {
      await Promise.all(message.ids.map(deleteComment));
    } catch {
      showError('撤回失败，请稍后再试');
      needFull = true;
      poll();
    }
  }

  // ---------- sending ----------

  function snippetOf(message) {
    if (!message.payload) return '';
    const text = message.payload.text.replace(/\s+/g, ' ').trim();
    return (message.payload.sticker ? '[表情] ' : isVideo(message.payload) ? '[视频] ' : message.payload.img ? '[图片] ' : '') + (text.length > 60 ? text.slice(0, 60) + '…' : text);
  }

  function queue(payload) {
    const p = {
      key: 'p' + ++pendingCounter,
      g: Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join(''),
      from: role,
      payload,
      sentAt: now(),
      state: 'sending',
      tries: 0,
      posted: [],
      pending: true,
    };
    pending.set(p.key, p);
    lastActivity = now();
    p.slowTimer = setTimeout(() => { p.slow = true; render(); }, 2000);
    pinned = true; // sending follows the conversation down: one scroll, done by render
    render();
    deliver(p);
  }

  async function deliver(p) {
    if (p.state !== 'sending') { p.state = 'sending'; render(); } // a retry: show it's going again
    try {
      if (!p.chunks) {
        const header = { text: p.payload.text };
        if (p.payload.reply) header.reply = p.payload.reply;
        if (p.payload.swap) header.swap = 1;
        if (p.payload.sticker) header.sticker = 1;
        let data;
        if (p.payload.img) {
          header.img = { type: p.payload.img.blob.type, w: p.payload.img.w, h: p.payload.img.h };
          if (p.payload.img.poster) header.img.poster = p.payload.img.poster;
          data = new Uint8Array(await p.payload.img.blob.arrayBuffer());
        }
        const cipher = await encryptBytes(key, 'pc1|' + role, packPayload(header, data));
        p.chunks = [];
        // A big (or 换图) message starts with a tiny first piece carrying the encrypted thumbnail: it arrives first.
        let at = 0;
        if (p.payload.img?.thumb && (p.payload.swap || cipher.length > CHUNK_CHARS)) {
          p.thumb = await encryptJson(key, 'pc1t', { d: p.payload.img.thumb, w: p.payload.img.w, h: p.payload.img.h });
          p.chunks.push(cipher.slice(0, 1000));
          at = 1000;
        }
        for (; at < cipher.length; at += CHUNK_CHARS) p.chunks.push(cipher.slice(at, at + CHUNK_CHARS));
        saveOutbox(p); // until every piece is up: finished on the next open if the app is left first
      }
      const total = p.chunks.length;
      // An image's pieces all go up at once: done sooner, so leaving the app right after sending rarely cuts it short.
      // p.posted is indexed by piece.
      const todo = [...Array(total).keys()].filter(index => !p.posted[index]);
      const upload1 = async index => {
        // Every message carries its id (g), text too: a retry after a lost reply is recognised as the same message.
        const meta = total > 1 ? { f: role, k: 'j', g: p.g, i: index, n: total } : { f: role, k: 'j', g: p.g };
        if (index === 0 && p.thumb) meta.t = p.thumb;
        const post = async () => {
          const startedAt = Date.now();
          const { data } = await api('POST', `${base}/${issue}/comments`, { body: formatBody(meta, p.chunks[index]) }, {}, total > 1 ? 90000 : 30000);
          learnClock(data.created_at, startedAt);
          p.posted[index] = data;
        };
        // Big picture pieces share a few upload slots across all messages; text and the tiny thumbnail piece skip the line.
        await (p.payload.img && !(index === 0 && p.thumb) ? inImageSlot(post) : post());
      };
      const upload = async () => { for (let index; !p.discarded && (index = todo.shift()) !== undefined;) await upload1(index); };
      if (p.thumb && todo[0] === 0) await upload1(todo.shift()); // thumbnail piece first, alone
      // One upload per piece, all at once (the picture slots pace them). Wait for every one to finish,
      // even after a failure: a retry while pieces are still in flight would upload them twice.
      const results = await Promise.allSettled(Array.from({ length: todo.length }, () => upload())); // (length read once: workers take from todo)
      if (p.discarded) { dropOutbox(p.g); p.posted.forEach(raw => raw && deleteComment(raw.id).catch(() => {})); return; } // deleted meanwhile
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      // Done: hand the view over to the real message so it doesn't re-animate.
      clearTimeout(p.slowTimer);
      pending.delete(p.key);
      dropOutbox(p.g);
      noteStreak(true);
      for (const raw of p.posted) if (raw) store(raw);
      commentCount = comments.size;
      issueEtag = null;
      const realKey = 'g' + p.g;
      const view = views.get(p.key);
      if (view) { views.delete(p.key); views.set(realKey, view); view.sig = ''; }
      messages.set(realKey, { key: realKey, payload: p.payload });
      await rebuild();
      render();
    } catch (error) {
      if (p.discarded) return;
      p.tries++;
      if (p.tries < 3 && error.status !== 401 && error.status !== 422) {
        p.retryTimer = setTimeout(() => deliver(p), [2000, 5000, 10000][p.tries - 1]);
      } else {
        p.state = 'failed';
        render();
      }
    }
  }

  // Several pictures sent in a row would otherwise all upload at once and hold up a text typed meanwhile.
  let imageUploads = 0;
  const slotWaiters = [];
  async function inImageSlot(task) {
    while (imageUploads >= IMAGE_UPLOADS) await new Promise(resolve => slotWaiters.push(resolve));
    imageUploads++;
    try { return await task(); } finally { imageUploads--; slotWaiters.shift()?.(); }
  }

  function discard(p) {
    p.discarded = true; // pieces still uploading are removed when they finish
    clearTimeout(p.retryTimer);
    clearTimeout(p.slowTimer);
    pending.delete(p.key);
    dropOutbox(p.g);
    p.posted.forEach(raw => deleteComment(raw.id).catch(() => {}));
    render();
  }

  // iPhone freezes the app as soon as it's left, so a message sent just before leaving can be cut short
  // (a picture is several comments): its pieces are kept here and finished on the next open.
  const readOutbox = () => { try { return JSON.parse(localStorage.getItem(outboxKey)) || {}; } catch { return {}; } };
  const writeOutbox = box => {
    try { Object.keys(box).length ? localStorage.setItem(outboxKey, JSON.stringify(box)) : localStorage.removeItem(outboxKey); } catch {}
  };
  function saveOutbox(p) {
    const box = readOutbox();
    box[p.g] = { chunks: p.chunks, thumb: p.thumb || '', sentAt: p.sentAt };
    writeOutbox(box);
  }
  function dropOutbox(g) {
    const box = readOutbox();
    if (box[g]) { delete box[g]; writeOutbox(box); }
  }

  // Until v44 the outbox had no role in its name: take over this role's messages (they decrypt as ours), leave the rest.
  async function adoptOldOutbox() {
    const oldKey = OUTBOX + repo + ':' + issue;
    let old;
    try { old = JSON.parse(localStorage.getItem(oldKey) || 'null'); } catch {}
    if (!old) return;
    const box = readOutbox(), rest = {};
    for (const [g, saved] of Object.entries(old)) {
      const ours = Array.isArray(saved?.chunks) && await openPayload({ f: role }, saved.chunks.join(''));
      if (ours) box[g] = saved; else rest[g] = saved;
    }
    writeOutbox(box);
    try { Object.keys(rest).length ? localStorage.setItem(oldKey, JSON.stringify(rest)) : localStorage.removeItem(oldKey); } catch {}
  }

  // After the first sync: pick up pictures that didn't finish, with the pieces the server already has.
  async function resumeOutbox() {
    await adoptOldOutbox();
    const box = readOutbox();
    const live = new Set([...pending.values()].map(p => p.g));
    for (const [g, saved] of Object.entries(box)) {
      if (live.has(g)) continue;
      if (!Array.isArray(saved.chunks)) { dropOutbox(g); continue; }
      const parts = [...comments.values()].filter(c => c.meta?.g === g);
      let posted = [];
      for (const c of parts) posted[c.meta.i || 0] = c.raw;
      if (saved.chunks.every((_, index) => posted[index])) { dropOutbox(g); continue; }
      const payload = await openPayload({ f: role }, saved.chunks.join(''));
      if (!payload) { dropOutbox(g); continue; }
      // Too old to send on its own (nothing went up within an hour, or it's nearly a day old):
      // shown as 未送达 with 重发 / 删除, never sent out of the blue and never dropped silently.
      const late = now() - saved.sentAt > 20 * HOUR || !parts.length && now() - saved.sentAt > HOUR;
      if (late && parts.length) { parts.forEach(c => deleteComment(c.id).catch(() => {})); posted = []; } // resent whole
      const p = { key: 'p' + ++pendingCounter, g, from: role, payload, sentAt: saved.sentAt, state: late ? 'failed' : 'sending', late, tries: 0, posted, pending: true, chunks: saved.chunks, thumb: saved.thumb || undefined };
      pending.set(p.key, p);
      if (!late) deliver(p);
    }
    if (pending.size) { await rebuild(); render(); }
  }

  // Pinyin / kana still being picked when 发送 is tapped: emptying the box under the keyboard's
  // half-finished word left iPhone's keyboard typing into nothing. Finish the word first (a quick
  // blur and focus, only in that case), then send and empty the box.
  let composing = false;
  draft.addEventListener('compositionstart', () => { composing = true; });
  draft.addEventListener('compositionend', () => { composing = false; });
  function sendText() {
    const refocus = composing && document.activeElement === draft;
    if (refocus) { draft.blur(); composing = false; }
    const text = draft.value.trim();
    if (!text) { if (refocus) draft.focus({ preventScroll: true }); return; }
    showError('');
    // The box empties first, so the next sentence can be typed at once; then only the new bubble is drawn.
    const reply = takeReply();
    draft.value = '';
    draft.setSelectionRange?.(0, 0); // caret back at the start of the empty box
    resize();
    if (refocus) draft.focus({ preventScroll: true }); // still inside the tap: the keyboard stays
    queue({ text, reply });
  }

  // A picked photo is shown first, with a mirror switch: front-camera selfies come out flipped
  // compared with what you saw while taking them, so those start mirrored.
  async function sendImage(file, preview = true) {
    if (file?.type.startsWith('video/')) return sendVideo(file);
    if (!file || !file.type.startsWith('image/')) return;
    showError('');
    let mirror = await isSelfie(file);
    if (!preview) return queueImage(file, mirror);
    // The sheet opens at once; the picture shown is the small, already-compressed copy:
    // a full-size camera photo (tens of megapixels) is too heavy for the phone to draw smoothly.
    $('#preview')?.remove();
    const sheet = document.createElement('div');
    sheet.id = 'preview';
    sheet.dataset.busy = 'true';
    const img = new Image();
    img.alt = '';
    const stage = document.createElement('div');
    stage.className = 'stage';
    stage.append(img);
    const bar = document.createElement('div');
    bar.className = 'bar';
    const button = (label, className, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = className;
      b.textContent = label;
      b.addEventListener('click', onClick);
      return b;
    };
    let ready = null, url = '', closed = false, swap = false;
    const flip = button('镜像', 'flip', () => { mirror = !mirror; show(); });
    // 换图: the other side sees it blurred until they send a picture back.
    const trade = button('换图', 'flip trade', () => { swap = !swap; show(); });
    const show = () => {
      img.classList.toggle('flipped', mirror);
      flip.setAttribute('aria-pressed', String(mirror));
      trade.setAttribute('aria-pressed', String(swap));
    };
    const close = () => { closed = true; sheet.remove(); if (url) URL.revokeObjectURL(url); updateVeil(); markRead(); };
    // Shrinking starts right away; the preview shows the small copy, never the full-size photo.
    const small = compress(file);
    const send = button('发送', 'send', async () => {
      const flipped = mirror;
      sheet.remove(); // feels instant; the work below finishes in the background
      updateVeil(); markRead();
      try {
        const picked = await small;
        if (url) URL.revokeObjectURL(url);
        queue({ text: '', img: flipped ? await compress(picked.blob, true) : picked, reply: takeReply(), swap });
      } catch {
        showError('这张图片无法处理，换一张试试');
      }
    });
    bar.append(button('取消', 'cancel', close), flip, trade, send);
    show();
    sheet.append(stage, bar);
    document.body.append(sheet);
    updateVeil();
    // On a computer, Enter sends the picture (Esc cancels, as everywhere).
    const onKey = event => {
      if (!sheet.isConnected) return document.removeEventListener('keydown', onKey, true);
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.shiftKey) return;
      if (event.target instanceof HTMLButtonElement) return; // a focused button (取消, 镜像…) does its own thing
      event.preventDefault();
      event.stopPropagation();
      document.removeEventListener('keydown', onKey, true);
      send.click();
    };
    document.addEventListener('keydown', onKey, true);
    try {
      ready = await small;
    } catch {
      if (!closed && sheet.isConnected) { close(); showError('这张图片无法处理，换一张试试'); }
      return;
    }
    if (closed || !sheet.isConnected) return;
    url = URL.createObjectURL(ready.blob);
    img.src = url;
    delete sheet.dataset.busy;
  }

  async function queueImage(file, mirror) {
    try {
      queue({ text: '', img: await compress(file, mirror), reply: takeReply() });
    } catch {
      showError('这张图片无法处理，换一张试试');
    }
  }

  // iPhone photos name the lens in their EXIF data ("... front camera ...").
  async function isSelfie(file) {
    try {
      const head = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer());
      return /front (truedepth )?camera/i.test(new TextDecoder('latin1').decode(head));
    } catch { return false; }
  }

  // Decode a picture for drawing. createImageBitmap can stall on big photos in iPhone Safari,
  // so give it a few seconds and fall back to a plain <img> (which also honours EXIF rotation).
  async function loadPicture(blob) {
    const viaImg = () => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = URL.createObjectURL(blob);
    });
    if (!window.createImageBitmap) return viaImg();
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 6000));
    try {
      return await Promise.race([createImageBitmap(blob, { imageOrientation: 'from-image' }), timeout]);
    } catch {
      return viaImg();
    }
  }

  // Shrink until it fits the budget: GitHub comments are small, and every byte is downloaded by both sides.
  // The big photo is drawn once; smaller tries are drawn from that copy, which keeps a phone responsive.
  async function compress(file, mirror = false) {
    const picture = await loadPicture(file);
    const attempts = [[1080, .66], [1080, .56], [960, .52], [800, .5], [640, .45]];
    const { width, height } = picture; // read now: a closed ImageBitmap reports 0
    const fit = max => {
      const scale = Math.min(1, max / Math.max(width, height));
      return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    };
    const draw = (source, w, h, flip) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, w, h);
      if (flip) context.setTransform(-1, 0, 0, 1, w, 0);
      context.drawImage(source, 0, 0, w, h);
      return canvas;
    };
    const base = draw(picture, ...fit(attempts[0][0]), mirror);
    picture.close?.();
    if (picture.src?.startsWith('blob:')) URL.revokeObjectURL(picture.src);
    let blob, canvas = base;
    for (const [max, quality] of attempts) {
      const [w, h] = fit(max);
      if (w !== canvas.width) {
        if (canvas !== base) canvas.width = 0;
        canvas = draw(base, w, h, false);
      }
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= IMAGE_BUDGET) break;
    }
    const size = { w: canvas.width, h: canvas.height };
    // A tiny copy (~1 KB) goes out first so the other side sees the picture at once.
    const t = Math.min(1, 40 / Math.max(size.w, size.h));
    const thumb = draw(canvas, Math.max(1, Math.round(size.w * t)), Math.max(1, Math.round(size.h * t)), false);
    size.thumb = thumb.toDataURL('image/jpeg', .5);
    thumb.width = 0;
    canvas.width = 0;
    base.width = 0; // let iPhone Safari free the canvas memory now
    if (!blob) throw new Error('encode failed');
    return { blob, ...size };
  }

  // ---------- short videos ----------
  // Shown like a picture: the first 5 seconds, redrawn small and recorded again on this phone
  // (iPhone gives H.264 mp4, other browsers mp4 or webm), then encrypted and sent in pieces.
  function sendVideo(file) {
    showError('');
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) { showError('这台设备的浏览器还不能发视频'); return; }
    if (file.size > 500 * 1024 * 1024) { showError('这段视频太大了，剪短一点再发'); return; }
    $('#preview')?.remove();
    const sheet = document.createElement('div');
    sheet.id = 'preview';
    sheet.className = 'video';
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.autoplay = true;
    video.src = url;
    const stage = document.createElement('div');
    stage.className = 'stage';
    const note = document.createElement('p');
    note.className = 'note';
    stage.append(video, note);
    video.addEventListener('loadedmetadata', () => {
      note.textContent = video.duration > VIDEO_SECONDS + .3 ? `只发前 ${VIDEO_SECONDS} 秒` : '';
    });
    video.addEventListener('timeupdate', () => { if (video.currentTime > VIDEO_SECONDS) video.currentTime = 0; });
    const bar = document.createElement('div');
    bar.className = 'bar';
    const button = (label, className, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = className;
      b.textContent = label;
      b.addEventListener('click', onClick);
      return b;
    };
    let work = null;
    // Done with the picked file once this closes (sent, cancelled or failed): clear the picker so it can be picked again.
    const close = () => { work?.cancel(); sheet.remove(); video.pause(); video.removeAttribute('src'); URL.revokeObjectURL(url); fileInput.value = ''; updateVeil(); markRead(); };
    sheet.dispose = close; // Esc closes it the same way (frees the picked video)
    let working = false;
    const send = button('发送', 'send', () => {
      if (working) return;
      working = true;
      // Started inside the tap, so the phone lets the clip play with its sound while it's recorded.
      // The sheet stays (a few seconds, the length of the clip) and says what it's doing.
      work = transcodeVideo(file, mirror);
      flip.disabled = true;
      sheet.dataset.working = 'true';
      send.disabled = true;
      note.textContent = '正在压缩…';
      work.then(clip => {
        if (!sheet.isConnected) return; // 取消 while it was working
        work = null;
        close();
        queue({ text: '', img: clip, reply: takeReply() });
      }).catch(error => {
        if (!sheet.isConnected || error?.message === 'cancelled') return;
        work = null;
        close();
        showError({ 'too big': '这段视频压缩后还是太大，剪短一点试试', left: '处理视频时离开了页面，请重新发送', stuck: '视频播放卡住了，没压完整，请重新发送' }[error?.message] || '这段视频无法处理，换一段试试');
      });
    });
    // 镜像: flips the clip left-right (front camera), shown here and recorded that way.
    let mirror = false;
    const flip = button('镜像', 'flip', () => { mirror = !mirror; video.classList.toggle('flipped', mirror); flip.setAttribute('aria-pressed', String(mirror)); });
    flip.setAttribute('aria-pressed', 'false');
    bar.append(button('取消', 'cancel', close), flip, send);
    sheet.append(stage, bar);
    document.body.append(sheet);
    updateVeil();
    const onKey = event => {
      if (!sheet.isConnected) return document.removeEventListener('keydown', onKey, true);
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.shiftKey) return;
      if (event.target instanceof HTMLButtonElement) return;
      event.preventDefault();
      event.stopPropagation();
      document.removeEventListener('keydown', onKey, true);
      send.click();
    };
    document.addEventListener('keydown', onKey, true);
    video.play().catch(() => {});
  }

  // Must be called from a tap: play() and the AudioContext are set up before the first await.
  function transcodeVideo(file, mirror = false) {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.preload = 'auto';
    video.src = url;
    // Kept in the page (but invisible) so every browser keeps decoding frames.
    video.style.cssText = 'position:fixed;left:0;top:0;width:16px;height:16px;opacity:.01;pointer-events:none;z-index:0';
    document.body.append(video);
    let audio = null, context = null;
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      context = new Context();
      const source = context.createMediaElementSource(video); // the sound goes into the recording, not the speaker
      const out = context.createMediaStreamDestination();
      source.connect(out);
      audio = out.stream.getAudioTracks()[0] || null;
      context.resume?.().catch(() => {});
    } catch { audio = null; }
    let started = video.play().catch(() => { video.muted = true; audio = null; return video.play(); });
    let cancelled = false, cleaned = false, stopNow = null;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      video.pause();
      video.remove();
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
      context?.close?.().catch(() => {});
    };
    const job = (async () => {
      try {
        await started;
        if (cancelled) throw new Error('cancelled');
        if (video.readyState < 2) await new Promise((resolve, reject) => {
          video.addEventListener('loadeddata', resolve, { once: true });
          video.addEventListener('error', reject, { once: true });
          setTimeout(() => reject(new Error('slow')), 10000);
        });
        if (cancelled) throw new Error('cancelled');
        const vw = video.videoWidth, vh = video.videoHeight;
        if (!vw || !vh) throw new Error('no picture');
        const scale = Math.min(1, 480 / Math.max(vw, vh));
        const even = n => Math.max(2, Math.round(n * scale / 2) * 2); // H.264 wants even sizes
        const w = even(vw), h = even(vh);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const draw = canvas.getContext('2d');
        if (mirror) draw.setTransform(-1, 0, 0, 1, w, 0);
        draw.drawImage(video, 0, 0, w, h);
        const still = max => {
          const t = Math.min(1, max / Math.max(w, h));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * t));
          c.height = Math.max(1, Math.round(h * t));
          c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
          const d = c.toDataURL('image/jpeg', max > 100 ? .6 : .5);
          c.width = 0;
          return d;
        };
        const thumb = still(40), poster = still(320);
        const tracks = [canvas.captureStream(30).getVideoTracks()[0]];
        if (audio && !video.muted) tracks.push(audio);
        // H.264 mp4 plays everywhere (iPhone included); webm only where the browser can't make mp4 that way.
        const can = t => MediaRecorder.isTypeSupported?.(t);
        const types = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4;codecs=avc1', ...(can('video/webm') ? [] : ['video/mp4']), 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
        const mimeType = types.find(can) || '';
        const recorder = new MediaRecorder(new MediaStream(tracks), { ...(mimeType && { mimeType }), videoBitsPerSecond: 350000, audioBitsPerSecond: 32000 });
        const parts = [];
        recorder.ondataavailable = event => { if (event.data?.size) parts.push(event.data); };
        const done = new Promise(resolve => { recorder.onstop = resolve; });
        const from = video.currentTime;
        recorder.start(1000);
        // Only a clip that really reached 5 s (or its own end) is sent. Stuck, left or cancelled: nothing goes out.
        const outcome = await new Promise(resolve => {
          let over = false;
          const finish = kind => {
            if (over) return;
            over = true;
            clearTimeout(giveUp);
            document.removeEventListener('visibilitychange', away);
            video.removeEventListener('ended', ended);
            stopNow = null;
            resolve(kind);
          };
          // Leaving the app freezes the clip mid-way: stop and ask to send again rather than send a broken one.
          const away = () => { if (document.hidden) finish('left'); };
          const ended = () => finish('done');
          document.addEventListener('visibilitychange', away);
          stopNow = () => finish('cancelled');
          const end = from + VIDEO_SECONDS;
          const giveUp = setTimeout(() => finish('stuck'), (VIDEO_SECONDS + 4) * 1000); // the picture froze
          const step = () => {
            if (over) return;
            if (video.ended || video.currentTime >= end) return finish('done');
            draw.drawImage(video, 0, 0, w, h);
            requestAnimationFrame(step);
          };
          video.addEventListener('ended', ended);
          step();
        });
        recorder.stop();
        await done;
        canvas.width = 0;
        if (outcome !== 'done') throw new Error(outcome);
        const type = (recorder.mimeType || mimeType || 'video/webm').split(';')[0];
        const blob = new Blob(parts, { type });
        if (!blob.size) throw new Error('empty');
        if (blob.size > VIDEO_MAX) throw new Error('too big');
        return { blob, w, h, thumb, poster };
      } finally {
        cleanup();
      }
    })();
    // 取消 stops the decoding and recording at once, not after the clip is done.
    job.cancel = () => { if (cancelled) return; cancelled = true; stopNow?.(); cleanup(); };
    return job;
  }

  // ---------- stickers (saved on this device only) ----------
  // Kept in this phone's IndexedDB; a sent sticker travels inside the normal encrypted message,
  // so the other side needs nothing installed, and nothing is left behind when the chat expires.

  // Each picture is its own record ('sticker:<id>'); a small index holds order, pins and last use,
  // so sending one sticker rewrites a few hundred bytes, not the whole collection.
  const STICKER_INDEX = 'stickers:index';
  const STICKER_GIF_MAX = 500 * 1024; // a GIF up to this size is kept as is, so it still moves
  const STICKER_BUDGET = 40 * 1024;    // one comment: a sticker goes out about as fast as a text
  let stickers = null; // [{ id, hash, type, w, h, pinned, used, added, data (ArrayBuffer, not in the index) }]
  const stickerUrls = new Map();
  const stickerButton = $('#stickers');

  async function loadStickers() {
    if (stickers) return stickers;
    let index = await cacheGet(STICKER_INDEX).catch(() => null);
    if (!Array.isArray(index)) index = await migrateStickers();
    const loaded = await Promise.all(index.map(async s => ({ ...s, data: await cacheGet('sticker:' + s.id).catch(() => null) })));
    stickers = loaded.filter(s => s.data && s.type);
    return stickers;
  }
  // v47–v48 kept every picture in one record ('stickers:v1').
  async function migrateStickers() {
    const old = await cacheGet('stickers:v1').catch(() => null);
    if (!Array.isArray(old) || !old.length) return [];
    const kept = old.filter(s => s?.data && s.type);
    for (const s of kept) await cacheSet('sticker:' + s.id, s.data);
    const index = kept.map(({ data, ...rest }) => rest);
    await cacheSet(STICKER_INDEX, index);
    cacheDelete('stickers:v1').catch(() => {});
    return index;
  }
  // Rejects when the phone could not store it: callers undo and say so, never claim it was saved.
  const saveStickerIndex = () => cacheSet(STICKER_INDEX, stickers.map(({ data, ...rest }) => rest));

  // ---------- sticker backup (encrypted, on GitHub) ----------
  // Each sticker is one or more comments on this person's own locked issue: "pc1s {s, i, n, p}" + a piece of
  // the encrypted sticker. Every device of this person syncs from it, so stickers survive re-adding the app,
  // emergency exit and a new phone. Kept apart from the chat issue, so the chat never waits for it, and the
  // cleanup and notify workflows (which only look at "pc1 " comments) leave it alone.
  // A sticker's cloud ids are kept in the index (s.cloud); only stickers this device doesn't have yet are downloaded.
  const STICKER_MARK = 'pc1s ';
  const STICKER_GONE = 'stickers:gone'; // cloud comments of stickers deleted here, still to remove (offline at the time)
  let stickerSyncing = null, stickerSyncedAt = 0;
  const stickerLabel = () => 'pc1s|' + role;
  const parseStickerBody = body => {
    if (typeof body !== 'string' || !body.startsWith(STICKER_MARK)) return null;
    const newline = body.indexOf('\n');
    try {
      const meta = JSON.parse(body.slice(STICKER_MARK.length, newline));
      return typeof meta.s === 'string' ? { meta, chunk: body.slice(newline + 1).trim() } : null;
    } catch { return null; }
  };

  async function stickerIssue(create) {
    if (stickerIssues[role] || !create) return stickerIssues[role];
    const { data } = await api('POST', `/repos/${repo}/issues`, { title: 'notes', body: 'Encrypted data. Do not edit.' });
    await api('PUT', `/repos/${repo}/issues/${data.number}/lock`, { lock_reason: 'off-topic' }).catch(() => {});
    await api('PATCH', `/repos/${repo}/issues/${data.number}`, { state: 'closed', state_reason: 'completed' }).catch(() => {});
    // Another of my devices may have made one meanwhile: keep the first one written down.
    await saveConfig(config => ({ stickerIssues: { ...config.stickerIssues, [role]: Number(config.stickerIssues?.[role]) || data.number } }));
    return stickerIssues[role];
  }

  async function uploadSticker(sticker, number) {
    const cipher = await encryptBytes(key, stickerLabel(), packPayload({ id: sticker.id, hash: sticker.hash, type: sticker.type, w: sticker.w, h: sticker.h, added: sticker.added }, new Uint8Array(sticker.data)));
    const pieces = [];
    for (let at = 0; at < cipher.length; at += CHUNK_CHARS) pieces.push(cipher.slice(at, at + CHUNK_CHARS));
    const ids = [], at = {};
    for (const [i, piece] of pieces.entries()) {
      const meta = { s: sticker.id, i, n: pieces.length };
      if (i === 0 && sticker.pinned) meta.p = 1;
      const { data } = await api('POST', `/repos/${repo}/issues/${number}/comments`, { body: STICKER_MARK + JSON.stringify(meta) + '\n' + piece }, {}, 60000);
      ids.push(data.id);
      at[data.id] = data.updated_at;
    }
    return { ids, at };
  }

  const deleteCloud = ids => Promise.all(ids.map(id => api('DELETE', `${base}/comments/${id}`).catch(error => { if (error.status !== 404) throw error; })));

  // Bring this device and the backup together: download what's missing here, upload what's only here,
  // drop what another device deleted. Runs in the background; at most one at a time.
  function syncStickers(force) {
    if (stickerSyncing) return stickerSyncing;
    if (!force && Date.now() - stickerSyncedAt < MINUTE) return Promise.resolve();
    stickerSyncing = (async () => {
      await loadStickers();
      let gone = await cacheGet(STICKER_GONE).catch(() => null) || [];
      const number = await stickerIssue(stickers.some(s => !s.cloud) || false);
      if (!number) return;
      if (gone.length) { await deleteCloud(gone).then(() => { gone = []; cacheSet(STICKER_GONE, gone).catch(() => {}); }, () => {}); }
      const server = await commentIds(number);
      const known = new Map();
      for (const sticker of stickers) for (const id of sticker.cloud || []) known.set(id, sticker);
      let changed = false;
      // Deleted on another device: every piece is gone from the backup.
      for (const sticker of [...stickers]) {
        if (sticker.cloud && sticker.cloudIssue !== number) { delete sticker.cloud; continue; } // backed up elsewhere: again here
        if (sticker.cloud && sticker.cloud.some(id => server.has(id)) && !sticker.cloud.every(id => server.has(id))) {
          // Some pieces lost: the backup can't be restored. Remove what's left and back it up again from here.
          deleteCloud(sticker.cloud.filter(id => server.has(id))).catch(() => {});
          for (const id of sticker.cloud) server.delete(id);
          delete sticker.cloud;
          changed = true;
          continue;
        }
        if (sticker.cloud && !sticker.cloud.some(id => server.has(id))) {
          stickers = stickers.filter(s => s !== sticker);
          URL.revokeObjectURL(stickerUrls.get(sticker.id) || '');
          stickerUrls.delete(sticker.id);
          cacheDelete('sticker:' + sticker.id).catch(() => {});
          changed = true;
        }
      }
      // Backups recorded before v70 may have been taken over with pieces missing: check each once.
      for (const sticker of stickers.filter(s => s.cloud?.length && !s.cloudOk)) {
        try {
          const { data } = await api('GET', `${base}/comments/${sticker.cloud[0]}`, null, {}, 60000);
          const parsed = parseStickerBody(data.body);
          const n = parsed?.meta.n || 1;
          if (parsed && parsed.meta.s === sticker.id && !parsed.meta.i && sticker.cloud.length === n && sticker.cloud.every(id => server.has(id))) sticker.cloudOk = true;
          else { deleteCloud(sticker.cloud.filter(id => server.has(id))).catch(() => {}); for (const id of sticker.cloud) server.delete(id); delete sticker.cloud; }
          changed = true;
        } catch (error) {
          if (error.status === 404) { delete sticker.cloud; changed = true; } else break; // offline: next time
        }
      }
      // New on the backup (or a pin changed): fetch just those comments.
      const wanted = [...server].filter(([id, at]) => !gone.includes(id) && (!known.has(id) || known.get(id).cloudAt?.[id] !== at)).map(([id]) => id);
      const fetched = [];
      for (let at = 0; at < wanted.length; at += 4) {
        fetched.push(...await Promise.all(wanted.slice(at, at + 4).map(id => api('GET', `${base}/comments/${id}`, null, {}, 60000).then(r => r.data, e => { if (e.status === 404) return null; throw e; }))));
      }
      const groups = new Map(), arriving = new Set();
      for (const raw of fetched) {
        const parsed = raw && parseStickerBody(raw.body);
        if (!parsed) continue;
        if (!groups.has(parsed.meta.s)) groups.set(parsed.meta.s, []);
        groups.get(parsed.meta.s).push({ raw, ...parsed });
      }
      for (const [sid, parts] of groups) {
        const local = stickers.find(s => s.id === sid);
        const head = parts.find(part => !part.meta.i);
        const n = head?.meta.n || 1;
        const ordered = [];
        for (const part of parts) ordered[part.meta.i || 0] = part;
        // Every piece 0..n-1 present (a hole in the middle must count: .some() would skip it).
        const complete = Boolean(head) && ordered.length === n && Array.from({ length: n }, (_, i) => ordered[i]).every(part => part && (part.meta.n || 1) === n);
        if (local && !local.cloud?.length && !complete) {
          // Half a backup (cut off while uploading). Still arriving if it's fresh; otherwise replace it from here.
          if (parts.every(part => Date.now() - Date.parse(part.raw.created_at) > 10 * MINUTE)) deleteCloud(parts.map(part => part.raw.id)).catch(() => {});
          else arriving.add(sid); // another device is uploading it right now: don't upload it twice
          continue;
        }
        if (local) {
          // Already here (or uploaded twice by two devices: keep the first, remove the rest).
          const mine = local.cloud || [];
          const extra = parts.filter(part => !mine.includes(part.raw.id));
          if (mine.length && extra.length) { deleteCloud(extra.map(part => part.raw.id)).catch(() => {}); continue; }
          if (!mine.length) { local.cloud = ordered.map(part => part.raw.id); local.cloudIssue = number; local.cloudOk = true; }
          if (head) local.pinned = Boolean(head.meta.p);
          local.cloudAt = { ...local.cloudAt, ...Object.fromEntries(parts.map(part => [part.raw.id, part.raw.updated_at])) };
          changed = true;
          continue;
        }
        if (!complete) continue; // still uploading: next time
        try {
          const { header, data } = unpackPayload(await decryptBytes(key, stickerLabel(), ordered.map(part => part.chunk).join('')));
          const bytes = data.slice().buffer;
          await cacheSet('sticker:' + sid, bytes);
          stickers.push({ id: sid, hash: header.hash, type: header.type, w: header.w, h: header.h, pinned: Boolean(head.meta.p), used: 0, added: header.added || Date.now(), data: bytes,
            cloud: ordered.map(part => part.raw.id), cloudIssue: number, cloudOk: true, cloudAt: Object.fromEntries(ordered.map(part => [part.raw.id, part.raw.updated_at])) });
          changed = true;
        } catch {}
      }
      // Only on this device: back it up.
      for (const sticker of stickers.filter(s => !s.cloud && !arriving.has(s.id))) {
        try {
          const { ids, at } = await uploadSticker(sticker, number);
          Object.assign(sticker, { cloud: ids, cloudAt: at, cloudIssue: number, cloudOk: true });
          changed = true;
        } catch { break; } // offline or limited: next time
      }
      if (changed) {
        await saveStickerIndex().catch(() => {});
        if (menu?.classList.contains('sticker-panel')) openStickers();
      }
      stickerSyncedAt = Date.now();
    })().catch(() => {}).finally(() => { stickerSyncing = null; });
    return stickerSyncing;
  }

  // Pin or unpin on the backup too (only its first piece's label changes).
  async function pinCloud(sticker) {
    const head = sticker.cloud?.[0];
    if (!head) return;
    try {
      const { data } = await api('GET', `${base}/comments/${head}`);
      const parsed = parseStickerBody(data.body);
      if (!parsed) return;
      const meta = { ...parsed.meta };
      if (sticker.pinned) meta.p = 1; else delete meta.p;
      const { data: saved } = await api('PATCH', `${base}/comments/${head}`, { body: STICKER_MARK + JSON.stringify(meta) + '\n' + parsed.chunk }, {}, 60000);
      sticker.cloudAt = { ...sticker.cloudAt, [head]: saved.updated_at };
      saveStickerIndex().catch(() => {});
    } catch {}
  }

  async function removeCloud(sticker) {
    if (!sticker.cloud?.length) return;
    try { await deleteCloud(sticker.cloud); } catch {
      const gone = await cacheGet(STICKER_GONE).catch(() => null) || [];
      cacheSet(STICKER_GONE, [...new Set([...gone, ...sticker.cloud])]).catch(() => {});
    }
  }
  function stickerUrl(sticker) {
    if (!stickerUrls.has(sticker.id)) stickerUrls.set(sticker.id, URL.createObjectURL(new Blob([sticker.data], { type: sticker.type })));
    return stickerUrls.get(sticker.id);
  }

  // Not the photo path: no white background (transparency stays), small, original shape.
  async function makeSticker(blob) {
    const picture = await loadPicture(blob);
    const { width, height } = picture; // read now: a closed ImageBitmap reports 0
    const done = () => { picture.close?.(); if (picture.src?.startsWith('blob:')) URL.revokeObjectURL(picture.src); };
    if (blob.type === 'image/gif' && blob.size <= STICKER_GIF_MAX) { done(); return { blob, w: width, h: height }; }
    const flattened = blob.type === 'image/gif'; // too big to keep moving: becomes a still sticker
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    let alpha = null, out = null;
    for (const [max, quality] of [[360, .82], [300, .76], [240, .7], [180, .65]]) {
      const scale = Math.min(1, max / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      if (alpha === null) {
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        alpha = false;
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 250) { alpha = true; break; }
      }
      out = await new Promise(resolve => canvas.toBlob(resolve, alpha ? 'image/png' : 'image/jpeg', quality));
      if (out && out.size <= STICKER_BUDGET) break;
    }
    const size = { w: canvas.width, h: canvas.height };
    canvas.width = 0;
    done();
    if (!out) throw new Error('encode failed');
    return { blob: out, ...size, flattened };
  }

  async function addSticker(blob) {
    try {
      const made = await makeSticker(blob);
      const data = await made.blob.arrayBuffer();
      const hash = toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
      await loadStickers();
      if (stickers.some(s => s.hash === hash)) { setStatus('已经在表情里了', 'ok'); return; }
      const sticker = { id: hash.slice(0, 12), hash, type: made.blob.type, w: made.w, h: made.h, pinned: false, used: 0, added: Date.now() };
      try {
        await cacheSet('sticker:' + sticker.id, data);
        stickers.push({ ...sticker, data });
        await saveStickerIndex();
      } catch {
        stickers = stickers.filter(s => s.id !== sticker.id);
        cacheDelete('sticker:' + sticker.id).catch(() => {});
        showError('表情没保存成功，手机空间可能不够');
        return;
      }
      if (made.flattened) showError(`这张动图太大（${Math.round(blob.size / 1024)}KB），存成了静态表情`);
      setStatus('已保存到表情', 'ok');
      if (menu?.classList.contains('sticker-panel')) openStickers();
      syncStickers(true); // backed up right away
    } catch {
      showError('这张图片做不成表情，换一张试试');
    }
  }

  async function sendSticker(sticker) {
    const blob = new Blob([sticker.data], { type: sticker.type });
    const img = { blob, w: sticker.w, h: sticker.h };
    // A big GIF takes several comments: a tiny blurred copy goes first, like a photo.
    if (blob.size > 40000) img.thumb = await stickerThumb(blob).catch(() => undefined);
    queue({ text: '', img, sticker: true, reply: takeReply() });
  }

  async function stickerThumb(blob) {
    const picture = await loadPicture(blob);
    const scale = 40 / Math.max(picture.width, picture.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close?.();
    if (picture.src?.startsWith('blob:')) URL.revokeObjectURL(picture.src);
    return canvas.toDataURL('image/jpeg', .5);
  }

  // The panel: all stickers (pinned first, then newest), ＋ 添加 last. Tap sends; long-press to pin or delete.
  let stickersOpening = false;
  async function openStickers() {
    if (stickersOpening) return; // a quick second tap must not make a second panel
    const wasOpen = menu?.classList.contains('sticker-panel');
    closeMenu();
    stickersOpening = true;
    try { await loadStickers(); } finally { stickersOpening = false; }
    syncStickers(); // anything new from my other devices shows up in a moment
    const panelBox = document.createElement('div');
    panelBox.className = 'popover sticker-panel';
    menu = panelBox;
    stickerButton.setAttribute('aria-expanded', 'true');
    let selected = null;
    const actions = document.createElement('div');
    actions.className = 'sticker-actions';
    actions.hidden = true;
    const cell = sticker => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sticker-cell';
      button.dataset.id = sticker.id;
      if (sticker.pinned) button.dataset.pinned = 'true';
      const img = new Image();
      img.src = stickerUrl(sticker);
      img.alt = '表情';
      img.draggable = false;
      button.append(img);
      let timer = null, long = false;
      button.addEventListener('pointerdown', () => {
        long = false;
        timer = setTimeout(() => { long = true; select(sticker); }, 450);
      });
      for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, () => clearTimeout(timer));
      button.addEventListener('contextmenu', event => { event.preventDefault(); select(sticker); });
      button.addEventListener('click', () => {
        if (long) return;
        if (selected) { select(null); return; }
        closeMenu();
        sendSticker(sticker);
      });
      return button;
    };
    const select = sticker => {
      selected = sticker;
      panelBox.querySelectorAll('.sticker-cell').forEach(b => b.toggleAttribute('data-selected', b.dataset.id === sticker?.id));
      actions.hidden = !sticker;
      if (!sticker) return;
      const pin = menuItem(sticker.pinned ? '取消置顶' : '置顶', async () => {
        sticker.pinned = !sticker.pinned;
        try { await saveStickerIndex(); pinCloud(sticker); } catch { sticker.pinned = !sticker.pinned; showError('没保存成功，请再试一次'); }
        openStickers();
      });
      let armedDelete = false;
      const remove = menuItem('删除', () => {
        if (!armedDelete) { armedDelete = true; remove.textContent = '确定删除？'; return; }
        stickers = stickers.filter(s => s !== sticker);
        URL.revokeObjectURL(stickerUrls.get(sticker.id) || '');
        stickerUrls.delete(sticker.id);
        saveStickerIndex().then(() => cacheDelete('sticker:' + sticker.id)).catch(() => showError('没删除成功，请再试一次'));
        removeCloud(sticker);
        openStickers();
      }, true);
      const cancel = menuItem('取消', () => select(null));
      actions.replaceChildren(pin, remove, cancel);
    };
    const section = (title, list) => {
      const heading = document.createElement('p');
      heading.className = 'note';
      heading.textContent = title;
      const grid = document.createElement('div');
      grid.className = 'sticker-grid';
      grid.append(...list.map(cell));
      return [heading, grid];
    };
    const body = document.createElement('div');
    body.className = 'sticker-body';
    const all = [...stickers].sort((x, y) => (y.pinned ? 1 : 0) - (x.pinned ? 1 : 0) || y.added - x.added);
    const [heading, grid] = section('我的表情', all);
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'sticker-cell add';
    add.textContent = '＋ 添加';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/*';
    file.multiple = true;
    file.hidden = true;
    add.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const files = [...file.files];
      file.value = '';
      for (const picked of files) {
        // Read into memory first: iPhone can lose access to a picked file once the input resets.
        try { await addSticker(new Blob([await picked.arrayBuffer()], { type: picked.type || 'image/jpeg' })); } catch { showError('这张图片读不了，换一张试试'); }
      }
    });
    grid.append(add, file);
    body.append(heading, grid);
    if (!stickers.length) {
      const hint = document.createElement('p');
      hint.className = 'note';
      hint.textContent = '点 ＋ 从相册添加；或者在聊天里长按图片 → 保存到这台设备的表情。表情只存在这台手机里。';
      body.append(hint);
    }
    panelBox.append(actions, body);
    $('#app').append(panelBox);
    // Just above the input bar, full width.
    const appBox = $('#app').getBoundingClientRect();
    panelBox.style.left = '8px';
    panelBox.style.right = '8px';
    panelBox.style.bottom = Math.round(appBox.bottom - form.getBoundingClientRect().top + 6) + 'px';
    if (wasOpen) panelBox.style.animation = 'none';
  }
  stickerButton.addEventListener('click', () => {
    if (menu?.classList.contains('sticker-panel')) { closeMenu(); return; }
    openStickers();
  });

  // ---------- reply ----------

  function setReply(message) {
    if (!message.payload) return;
    // Only which message is quoted is sent, never its words: the quote shows the original while it exists
    // and nothing of it once it has been recalled or has expired.
    const p = pending.get(message.key);
    replyTo = { k: p ? 'g' + p.g : message.key, f: message.from };
    $('#reply-text').textContent = `回复 ${nameOf(message.from)}：${snippetOf(message)}`;
    $('#reply-bar').hidden = false;
    draft.focus({ preventScroll: true });
  }

  // Answering their mood: the quote carries the mood itself (a mood isn't a message that can be recalled).
  function setMoodReply(text) {
    replyTo = { f: other, m: String(text).slice(0, 20) };
    $('#reply-text').textContent = `回复 ${nameOf(other)} 的心情：${replyTo.m}`;
    $('#reply-bar').hidden = false;
    if (!form.inert) draft.focus({ preventScroll: true });
  }

  function takeReply() {
    const reply = replyTo;
    replyTo = null;
    $('#reply-bar').hidden = true;
    return reply;
  }

  $('#reply-cancel').addEventListener('click', takeReply);

  // ---------- rendering ----------

  // Formatters are built once: creating them per message was the slowest part of drawing the list.
  const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
  const timeOf = ms => timeFormat.format(ms);

  function dayOf(ms) {
    const date = new Date(ms);
    const startOf = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(new Date()) - startOf(date)) / (24 * HOUR));
    if (days === 0) return '今天';
    if (days === 1) return '昨天';
    return dateFormat.format(date);
  }

  function remaining(ms) {
    const left = ms - now();
    if (left <= MINUTE) return '即将消失';
    if (left < HOUR) return Math.ceil(left / MINUTE) + ' 分钟后消失';
    return Math.min(24, Math.max(1, Math.round(left / HOUR))) + ' 小时后消失';
  }

  const isEmojiOnly = text => text.length <= 12 && /^(\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u.test(text) && !/^[\d\s#*]+$/.test(text);

  function ring(message) {
    const span = message.readAt ? READ_TTL : UNREAD_TTL;
    const fraction = Math.max(0, Math.min(1, (message.expiresAt - now()) / span));
    const circumference = 2 * Math.PI * 5;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 14 14');
    svg.classList.add('ring');
    if (message.expiresAt - now() < 30 * MINUTE) svg.classList.add('soon');
    svg.innerHTML = `<circle class="track" cx="7" cy="7" r="5"/><circle class="left" cx="7" cy="7" r="5" stroke-dasharray="${(fraction * circumference).toFixed(2)} ${circumference.toFixed(2)}"/>`;
    return svg;
  }

  // The quoted message's current words, or null once it is gone (recalled or expired).
  function quoteText(reply) {
    if (reply.m) return '心情：' + String(reply.m).slice(0, 20);
    const original = messages.get(reply.k) || [...pending.values()].find(p => 'g' + p.g === reply.k);
    if (!original) return null;
    return snippetOf(original) || (original.thumb ? '[图片]' : '…');
  }
  const bubbleSignature = m => JSON.stringify([m.payload?.reply ? quoteText(m.payload.reply) : '', m.complete, m.stale, m.broken, Boolean(m.payload), Boolean(m.thumb), m.reactions, names, m.swapState || '']);
  const metaSignature = m => JSON.stringify([
    m.pending ? m.state + m.tries + (m.slow ? 's' : '') : 'ok', m.readAt ? 1 : 0,
    m.expiresAt && remaining(m.expiresAt), m.expiresAt && Math.round((m.expiresAt - now()) / (5 * MINUTE)),
  ]);

  function ensureView(m) {
    let view = views.get(m.key);
    if (!view) {
      const li = document.createElement('li');
      li.className = 'msg';
      view = { li, sig: '', metaSig: '' };
      views.set(m.key, view);
      attachGestures(li, () => view.message);
    }
    view.message = m;
    view.li.dataset.mine = m.from === role;
    view.li.dataset.key = m.key;
    return view;
  }

  function updateView(view, m) {
    const sig = bubbleSignature(m);
    if (sig !== view.sig) {
      view.sig = sig;
      view.wrap = buildBubble(view, m);
      view.metaSig = '';
    }
    const metaSig = metaSignature(m);
    if (metaSig !== view.metaSig) {
      view.metaSig = metaSig;
      view.meta = buildMeta(m);
    }
    // Both sides show an avatar beside the first bubble of each run, like a messenger app.
    if (!view.avatar) { view.avatar = new Image(); view.avatar.className = 'avatar'; view.avatar.alt = ''; }
    const src = avatarOf(m.from);
    if (view.avatarSrc !== src) { view.avatarSrc = src; view.avatar.src = src; }
    // Their name sits above their avatar on the first bubble of each run (the header no longer shows it).
    const named = m.from === other && !view.li.classList.contains('follow');
    view.li.classList.toggle('named', named);
    if (named) {
      if (!view.who) { view.who = document.createElement('span'); view.who.className = 'who'; }
      if (view.who.textContent !== nameOf(other)) view.who.textContent = nameOf(other);
    }
    const parts = named ? [view.who, view.avatar, view.wrap, view.meta] : [view.avatar, view.wrap, view.meta];
    if (parts.some((part, index) => view.li.children[index] !== part) || view.li.children.length !== parts.length) view.li.replaceChildren(...parts);
  }

  function buildBubble(view, m) {
    const wrap = document.createElement('div');
    wrap.className = 'bubble-wrap';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    const payload = m.payload;

    if (m.broken || m.stale) {
      bubble.classList.add('broken');
      bubble.textContent = m.stale ? (m.from === other ? '（还没传完，对方下次打开时会自动补上）' : '（没发送完整，请重新发送）') : '（无法解密这条消息）';
    } else if (!payload && typeof m.thumb?.d === 'string' && m.thumb.d.startsWith('data:image/jpeg')) {
      // Blurred thumbnail in the same fixed box until the full picture arrives: no jump when it does.
      bubble.classList.add('has-image', 'thumb');
      const img = new Image();
      img.src = m.thumb.d;
      img.alt = '';
      bubble.append(img);
    } else if (!payload) {
      bubble.classList.add('loading');
      bubble.textContent = '图片加载中…';
    } else {
      if (payload.reply) {
        const quote = document.createElement('span');
        quote.className = 'quote';
        const who = document.createElement('b');
        who.textContent = nameOf(payload.reply.f);
        const text = quoteText(payload.reply);
        quote.classList.toggle('gone', text === null);
        quote.append(who, text ?? '原消息已消失');
        quote.addEventListener('click', event => { event.stopPropagation(); if (payload.reply.k) jumpTo(payload.reply.k); });
        bubble.append(quote);
      }
      if (payload.img && m.swapState === 'locked') {
        // Only the blurred small copy is shown; the real picture is never put on screen.
        bubble.classList.add('has-image', 'locked');
        const hasThumb = typeof m.thumb?.d === 'string' && m.thumb.d.startsWith('data:image/jpeg');
        const img = document.createElement(hasThumb ? 'img' : 'div');
        if (hasThumb) { img.src = m.thumb.d; img.alt = ''; } else img.className = 'ph';
        const label = document.createElement('button');
        label.type = 'button';
        label.className = 'unlock';
        label.textContent = '🔒 回张图或视频解锁';
        label.addEventListener('click', event => { event.stopPropagation(); pickFile(); });
        bubble.append(img, label);
      } else if (payload.sticker) {
        // A sticker: no bubble, its own shape, transparency kept.
        bubble.classList.add('sticker');
        if (!view.img) {
          view.url = URL.createObjectURL(payload.img.blob);
          view.img = new Image();
          view.img.src = view.url;
          view.img.alt = '表情';
          view.img.decoding = 'async';
          view.img.className = payload.img.w >= payload.img.h ? 'wide' : 'tall';
          if (payload.img.w && payload.img.h) view.img.style.aspectRatio = `${payload.img.w} / ${payload.img.h}`;
          view.img.addEventListener('load', () => { if (pinned) scrollToBottom(); });
        }
        bubble.append(view.img);
      } else if (isVideo(payload)) {
        // A short clip: cover picture with ▶; tap plays it here with sound, tap again pauses.
        bubble.classList.add('has-image', 'video');
        if (!view.clip) {
          view.url = URL.createObjectURL(payload.img.blob);
          const box = document.createElement('div');
          box.className = 'clip';
          const video = document.createElement('video');
          video.playsInline = true;
          video.setAttribute('playsinline', '');
          video.preload = 'metadata';
          video.disableRemotePlayback = true;
          const poster = payload.img.poster || (typeof m.thumb?.d === 'string' && m.thumb.d.startsWith('data:image/jpeg') ? m.thumb.d : '');
          if (poster) video.poster = poster;
          video.src = view.url;
          if (payload.img.w && payload.img.h) box.style.aspectRatio = `${payload.img.w} / ${payload.img.h}`;
          const play = document.createElement('span');
          play.className = 'play';
          play.setAttribute('aria-hidden', 'true');
          box.append(video, play);
          // A long press opens the menu; lifting the finger afterwards must not start the clip.
          // (Any tap without that menu plays it, however long the finger stayed.)
          box.addEventListener('click', event => {
            event.stopPropagation();
            if (menu || box.classList.contains('bad') || document.fullscreenElement || document.webkitFullscreenElement) return; // full screen: the player's own controls
            if (video.paused) { pauseClips(video); video.muted = false; video.play().catch(() => { video.muted = true; video.play().catch(() => {}); }); } else video.pause();
          });
          video.addEventListener('play', () => box.classList.add('playing'));
          video.addEventListener('pause', () => box.classList.remove('playing'));
          video.addEventListener('ended', () => { box.classList.remove('playing'); video.currentTime = 0; });
          video.addEventListener('webkitendfullscreen', () => { updateVeil(); markRead(); }); // iPhone player closed
          // e.g. a webm from an older computer browser on an iPhone: say so instead of a dead ▶.
          video.addEventListener('error', () => { box.classList.add('bad'); box.dataset.note = '这台设备放不了，长按可保存'; });
          view.clip = box;
        }
        bubble.append(view.clip);
      } else if (payload.img) {
        bubble.classList.add('has-image');
        if (!view.img) {
          view.url = URL.createObjectURL(payload.img.blob);
          view.img = new Image();
          view.img.src = view.url;
          view.img.alt = '图片';
          view.img.decoding = 'async';
          if (typeof m.thumb?.d === 'string' && m.thumb.d.startsWith('data:image/jpeg')) view.img.style.background = `center / cover no-repeat url("${m.thumb.d}")`; // shown while the full picture decodes
          view.img.addEventListener('click', event => { event.stopPropagation(); openViewer(view.url); });
          view.img.addEventListener('load', () => { if (pinned) scrollToBottom(); });
        }
        bubble.append(view.img);
        if (m.swapState) {
          const note = document.createElement('div');
          note.className = 'swap-note';
          note.textContent = m.swapState === 'done' ? '已换图' : '换图 · 等对方回图或视频';
          bubble.append(note);
        }
      }
      if (payload.text) {
        const text = document.createElement('div');
        text.className = 'text';
        text.textContent = payload.text;
        if (!payload.img && !payload.reply && isEmojiOnly(payload.text)) bubble.classList.add('emoji-only');
        bubble.append(text);
      }
    }
    wrap.append(bubble);

    const reactions = m.reactions ? Object.values(m.reactions).filter(Boolean) : [];
    if (reactions.length) {
      const badge = document.createElement('span');
      badge.className = 'reacts';
      badge.textContent = reactions.join('');
      badge.title = Object.entries(m.reactions).map(([who, emoji]) => nameOf(who) + ' ' + emoji).join('，');
      wrap.append(badge);
    }
    return wrap;
  }

  function buildMeta(m) {
    const mine = m.from === role;
    const meta = document.createElement('small');
    meta.className = 'meta';
    const add = (text, className) => {
      const span = document.createElement('span');
      span.textContent = text;
      if (className) span.className = className;
      meta.append(span);
    };
    add(timeOf(m.sentAt));
    if (m.pending) {
      if (m.state === 'failed') {
        add(m.late ? '未送达' : '发送失败', 'failed');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'link';
        retry.textContent = m.late ? '重发' : '重试';
        retry.addEventListener('click', () => {
          if (m.late) { m.late = false; m.sentAt = now(); saveOutbox(m); } // goes out as a new message, at the bottom
          m.tries = 0;
          deliver(m);
        });
        const drop = document.createElement('button');
        drop.type = 'button';
        drop.className = 'link danger';
        drop.textContent = '删除';
        drop.addEventListener('click', () => discard(m));
        meta.append(retry, drop);
      } else {
        if (m.slow || m.tries) {
          const spinner = document.createElement('span');
          spinner.className = 'spinner';
          spinner.title = m.tries ? `发送中（第 ${m.tries + 1} 次）` : '发送中';
          meta.append(spinner);
        }
      }
    } else {
      if (mine) add(m.readAt ? '已读' : '未读', m.readAt ? 'read' : '');
      meta.append(ring(m));
      add(remaining(m.expiresAt));
    }
    return meta;
  }

  // Both people's latest mood change, as a quiet line each (only on this phone; no extra requests).
  const moodLis = {};
  function moodNote(who) {
    const mood = who === role ? myMood : otherPresence?.mood, text = moodText(mood);
    // Only a recent change: a mood kept for days would otherwise sit at the top under an old date.
    if (!text || !Number.isFinite(mood.at) || now() - mood.at > 24 * HOUR) return null;
    let li = moodLis[who];
    if (!li) {
      li = moodLis[who] = document.createElement('li');
      li.className = 'event';
      li.addEventListener('click', who === role ? openMood : showTheirMood);
    }
    const label = `${who === role ? '我' : nameOf(other)} 把心情改成 ${text} · ${timeOf(mood.at)}`;
    if (li.textContent !== label) li.textContent = label;
    return { at: mood.at, li };
  }

  function dayNode(label) {
    if (!dayNodes.has(label)) {
      const li = document.createElement('li');
      li.className = 'day';
      li.textContent = label;
      dayNodes.set(label, li);
    }
    return dayNodes.get(label);
  }

  function render() {
    if (leaving) return; // signing out: the chat stays off the screen
    const all = [...messages.values(), ...pending.values()].sort((x, y) => x.sentAt - y.sentAt);
    const unread = all.filter(m => m.from === other && !m.readAt).length;
    document.title = unread && !focused() ? `(${unread}) ${APP_TITLE}` : APP_TITLE;
    setTabDot(Boolean(unread) && !focused());
    updateVeil();

    const stick = pinned;
    const before = list.children.length;
    const heightBefore = panel.scrollHeight;
    const nodes = [];
    let lastDay = '';
    // 换图: a swap picture unlocks once the person it was sent to sends any picture after it.
    const lastImage = { a: 0, b: 0 };
    // Only pictures that are really on the server: one still sending, or that failed, unlocks nothing.
    for (const m of all) if (!m.pending && m.payload?.img && !m.payload.sticker) lastImage[m.from] = Math.max(lastImage[m.from], m.sentAt);
    for (const m of all) {
      // Stickers don't count as a picture sent back.
      const answered = m.payload?.swap && lastImage[m.from === 'a' ? 'b' : 'a'] >= m.sentAt; // same second counts: times are whole seconds
      m.swapState = !m.payload?.swap ? '' : answered ? 'done' : m.from === role ? 'waiting' : 'locked';
    }
    // Mood changes, each as a quiet line at the time it was set.
    const moodLines = [moodNote(role), moodNote(other)].filter(Boolean).sort((x, y) => x.at - y.at);
    let nextMood = 0;
    const placeMoods = upTo => {
      for (; nextMood < moodLines.length && moodLines[nextMood].at <= upTo; nextMood++) {
        const day = dayOf(moodLines[nextMood].at);
        if (day !== lastDay) { nodes.push(dayNode(day)); lastDay = day; }
        nodes.push(moodLines[nextMood].li);
      }
    };
    all.forEach((m, index) => {
      placeMoods(m.sentAt);
      const day = dayOf(m.sentAt);
      if (day !== lastDay) { nodes.push(dayNode(day)); lastDay = day; }
      const joined = (a, b) => Boolean(a && b && !a.pending && !b.pending && b.from === a.from
        && b.sentAt - a.sentAt < 3 * MINUTE && dayOf(a.sentAt) === dayOf(b.sentAt) && (a.readAt ? 1 : 0) === (b.readAt ? 1 : 0)
        && !moodLines.some(line => a.sentAt < line.at && line.at <= b.sentAt)); // a mood line splits a run
      const view = ensureView(m);
      view.li.classList.toggle('grouped', joined(m, all[index + 1]));
      view.li.classList.toggle('follow', joined(all[index - 1], m));
      updateView(view, m);
      nodes.push(view.li);
    });
    placeMoods(Infinity);
    nodes.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] || null); });
    while (list.children.length > nodes.length) list.lastChild.remove();
    const keep = new Set(all.map(m => m.key));
    for (const [viewKey, view] of views) {
      if (!keep.has(viewKey)) {
        if (view.url) URL.revokeObjectURL(view.url);
        views.delete(viewKey);
      }
    }

    empty.hidden = all.length + moodLines.length > 0; // a mood line is something to show too
    if (empty.hidden === false) showEmpty('这里暂时没有消息', '已读消息 3 小时后自动删除，未读消息 24 小时后自动删除。');
    // Only when something was added or grew: nothing new must never move the list under the reader's finger.
    if (stick && panel.scrollHeight !== heightBefore) scrollToBottom();
    else if (!stick && list.children.length > before && all.length && all[all.length - 1].from === other) jump.hidden = false;
    if (list.classList.contains('no-anim')) requestAnimationFrame(() => list.classList.remove('no-anim'));
  }

  // The tab's little icon gets a green dot while there's something unread and Tide isn't in front.
  const tabIcon = document.querySelector('link[rel="icon"]');
  const plainIcon = tabIcon?.href || '';
  let dotIcon = '', dotShown = false;
  function setTabDot(show) {
    if (!tabIcon || show === dotShown) return;
    dotShown = show;
    if (!show) { tabIcon.href = plainIcon; return; }
    if (dotIcon) { tabIcon.href = dotIcon; return; }
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0, 64, 64);
      g.beginPath(); g.arc(48, 16, 14, 0, Math.PI * 2);
      g.fillStyle = '#1b1a18'; g.fill();
      g.beginPath(); g.arc(48, 16, 10.5, 0, Math.PI * 2);
      g.fillStyle = '#5fbf8a'; g.fill();
      dotIcon = canvas.toDataURL('image/png');
      if (dotShown) tabIcon.href = dotIcon;
    };
    img.src = plainIcon;
  }

  function jumpTo(messageKey) {
    const view = views.get(messageKey);
    if (!view) return showError('原消息已经消失了');
    view.li.scrollIntoView({ block: 'center' });
    view.li.classList.remove('flash');
    void view.li.offsetWidth;
    view.li.classList.add('flash');
  }

  // A full-screen picture (viewer or the send preview) sits above the chat: it counts as something to hide.
  // A full-screen picture, the send preview, or a video playing full screen (browser or iPhone player) covers the chat.
  const fullScreenPicture = () => Boolean(document.getElementById('viewer') || document.getElementById('preview') || document.fullscreenElement || document.webkitFullscreenElement
    || [...document.querySelectorAll('#messages video')].some(v => v.webkitDisplayingFullscreen));
  function updateVeil() {
    veil.hidden = focused() || !(messages.size + pending.size || fullScreenPicture());
    document.body.classList.toggle('veiled', !veil.hidden);
    if (!veil.hidden && !document.fullscreenElement && !document.webkitFullscreenElement && ![...document.querySelectorAll('#messages video')].some(v => v.webkitDisplayingFullscreen)) pauseClips();
  }

  function showError(text) {
    errorBox.textContent = text;
    errorBox.hidden = !text;
    if (text) setTimeout(() => { if (errorBox.textContent === text) showError(''); }, 5000);
  }

  // ---------- message menu & gestures ----------

  let menu = null;

  function closeMenu() {
    menu?.remove();
    menu = null;
    more.setAttribute('aria-expanded', 'false');
    $('#stickers').setAttribute('aria-expanded', 'false');
  }

  function placeMenu(element, anchor, alignRight) {
    const host = $('#app');
    host.append(element);
    const hostBox = host.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    let left = alignRight ? box.right - hostBox.left - width : box.left - hostBox.left;
    left = Math.max(8, Math.min(left, hostBox.width - width - 8));
    let top = box.bottom - hostBox.top + 6;
    if (top + height > hostBox.height - 8) top = box.top - hostBox.top - height - 6;
    element.style.left = left + 'px';
    element.style.top = Math.max(8, top) + 'px';
  }

  function menuItem(label, action, danger) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'item' + (danger ? ' danger' : '');
    button.textContent = label;
    button.addEventListener('click', action);
    return button;
  }

  function openMenu(m, anchor) {
    closeMenu();
    if (!m || m.pending || !m.payload) return;
    const mine = m.from === role;
    menu = document.createElement('div');
    menu.className = 'popover';
    menu.setAttribute('role', 'menu');
    if (!mine) {
      const row = document.createElement('div');
      row.className = 'reactions';
      for (const emoji of REACTIONS) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = emoji;
        button.setAttribute('aria-pressed', String(m.reactions?.[role] === emoji));
        button.addEventListener('click', () => { closeMenu(); react(m, emoji); });
        row.append(button);
      }
      menu.append(row);
    }
    menu.append(menuItem('回复', () => { closeMenu(); setReply(m); }));
    if (m.payload.text) {
      menu.append(menuItem('复制', () => {
        closeMenu();
        navigator.clipboard?.writeText(m.payload.text).catch(() => showError('复制失败'));
      }));
    }
    const clip = isVideo(m.payload);
    if (clip) {
      menu.append(menuItem('全屏播放', () => {
        closeMenu();
        const video = views.get(m.key)?.clip?.querySelector('video');
        if (!video) return;
        video.muted = false;
        video.play().catch(() => {});
        (video.webkitEnterFullscreen ? video.webkitEnterFullscreen() : video.requestFullscreen?.())?.catch?.(() => {});
      }));
      menu.append(menuItem('保存视频', () => { closeMenu(); saveImage(views.get(m.key)?.url); }));
    }
    if (m.payload.img && !clip && !m.payload.sticker && m.swapState !== 'locked') menu.append(menuItem('查看大图', () => { closeMenu(); openViewer(views.get(m.key)?.url); }));
    if (m.payload.img && !clip && m.swapState !== 'locked') menu.append(menuItem('保存到这台设备的表情', () => { closeMenu(); addSticker(m.payload.img.blob); }));
    if (m.payload.img && !clip && !m.payload.sticker && m.swapState !== 'locked') menu.append(menuItem('保存图片', () => { closeMenu(); saveImage(views.get(m.key)?.url); }));
    if (mine) {
      menu.append(menuItem(armed === m.key ? '确定撤回？再点一次' : '撤回', () => {
        if (armed !== m.key) {
          armed = m.key;
          openMenu(m, anchor);
          return;
        }
        armed = null;
        closeMenu();
        recall(m);
      }, true));
    }
    placeMenu(menu, anchor, mine);
  }

  function attachGestures(li, getMessage) {
    let timer = null;
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let tracking = false;

    li.addEventListener('click', event => {
      if (li.classList.contains('grouped') && !event.target.closest('img, .quote, button')) li.classList.toggle('peek');
    });
    li.addEventListener('contextmenu', event => {
      event.preventDefault();
      openMenu(getMessage(), li.querySelector('.bubble') || li);
    });
    li.addEventListener('dblclick', event => {
      const m = getMessage();
      if (m.from !== other || !m.payload || event.target.closest('img, .quote, .clip')) return;
      window.getSelection()?.removeAllRanges();
      react(m, '❤️');
    });
    li.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse' || event.target.closest('button')) return;
      startX = event.clientX;
      startY = event.clientY;
      dx = 0;
      tracking = true;
      timer = setTimeout(() => {
        tracking = false;
        openMenu(getMessage(), li.querySelector('.bubble') || li);
      }, 480);
    });
    li.addEventListener('pointermove', event => {
      if (!tracking) return;
      const moveX = event.clientX - startX;
      const moveY = event.clientY - startY;
      if (Math.abs(moveX) > 8 || Math.abs(moveY) > 8) clearTimeout(timer);
      if (Math.abs(moveY) > Math.abs(moveX) && Math.abs(moveY) > 10) { tracking = false; reset(); return; }
      dx = Math.min(0, Math.max(-90, moveX));
      if (dx < -4) {
        li.classList.add('swiping');
        li.style.transform = `translateX(${dx}px)`;
      }
    });
    // Only a real lift of the finger replies; a cancelled or wandering gesture just springs back.
    const end = event => {
      clearTimeout(timer);
      if (event.type === 'pointerup' && tracking && dx < -60) setReply(getMessage());
      tracking = false;
      reset();
    };
    const reset = () => {
      li.classList.remove('swiping');
      li.style.transform = '';
      dx = 0;
    };
    li.addEventListener('pointerup', end);
    li.addEventListener('pointercancel', end);
    li.addEventListener('pointerleave', end);
  }

  document.addEventListener('pointerdown', event => {
    if (menu && !menu.contains(event.target) && !event.target.closest?.('#more, #stickers, #self, #seen, #peer-mood')) {
      closeMenu();
      if (armed) { armed = null; render(); }
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || locked) return;
    const covered = menu || $('#viewer') || $('#preview');
    if (covered) { closeMenu(); $('#viewer')?.remove(); const sheet = $('#preview'); sheet?.dispose ? sheet.dispose() : sheet?.remove(); updateVeil(); markRead(); }
    else if (!$('#reply-bar').hidden) takeReply(); // Esc also drops a reply that's being written
  });
  // On a computer: just start typing. A key pressed anywhere outside a text field goes into the message box.
  document.addEventListener('keydown', event => {
    if (locked || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (matchMedia('(pointer: coarse)').matches) return; // phones: the keyboard only opens on a tap
    if (!(event.key.length === 1 || event.key === 'Process') || event.key === ' ' && document.activeElement?.tagName === 'BUTTON') return;
    const at = document.activeElement;
    if (at === draft || at?.closest?.('input, textarea, select, [contenteditable]')) return;
    if ($('#viewer') || $('#preview') || form.hidden || (menu && !menu.classList.contains('sticker-panel'))) return;
    draft.focus({ preventScroll: true }); // the key then lands in the box
  });
  panel.addEventListener('scroll', () => { if (menu && !menu.classList.contains('settings')) closeMenu(); }, { passive: true });

  // On iPhone the share sheet has "存储图像" (save to Photos); elsewhere it is a normal download.
  async function saveImage(url) {
    if (!url) return;
    try {
      const blob = await (await fetch(url)).blob();
      const ext = { 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm', 'image/gif': 'gif' }[blob.type] || 'jpg';
      const file = new File([blob], `${blob.type.startsWith('video/') ? 'video' : 'image'}-${Date.now()}.${ext}`, { type: blob.type || 'image/jpeg' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.click();
    } catch (error) {
      if (error?.name !== 'AbortError') setStatus('保存失败', 'warn');
    }
  }

  // Full-screen image: pinch or double-tap to zoom the picture only, drag to move it,
  // tap or swipe down to close. The chat page itself never zooms.
  function openViewer(url) {
    if (!url) return;
    $('#viewer')?.remove();
    const viewer = document.createElement('div');
    viewer.id = 'viewer';
    const img = new Image();
    img.src = url;
    img.alt = '图片';
    img.draggable = false;
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'icon';
    close.setAttribute('aria-label', '关闭');
    close.textContent = '✕';
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'save';
    save.textContent = '保存图片';
    save.addEventListener('click', event => { event.stopPropagation(); saveImage(url); });
    viewer.append(img, close, save);
    document.body.append(viewer);
    updateVeil();

    const MAX = 5;
    let scale = 1, tx = 0, ty = 0;
    const points = new Map();
    let pinch = null, drag = null, moved = false, downAt = 0, lastTap = 0, tapTimer = 0;

    const center = () => ({ x: innerWidth / 2, y: innerHeight / 2 });
    function clamp() {
      const w = img.offsetWidth * scale, h = img.offsetHeight * scale;
      const mx = Math.max(0, (w - innerWidth) / 2), my = Math.max(0, (h - innerHeight) / 2);
      tx = Math.min(mx, Math.max(-mx, tx));
      ty = Math.min(my, Math.max(-my, ty));
    }
    function apply(animate) {
      img.style.transition = animate ? 'transform .22s ease' : 'none';
      img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    }
    function zoomAt(x, y, next) {
      const c = center();
      const px = (x - c.x - tx) / scale, py = (y - c.y - ty) / scale;
      scale = next;
      tx = x - c.x - scale * px;
      ty = y - c.y - scale * py;
      if (scale <= 1) { scale = 1; tx = 0; ty = 0; }
      clamp();
    }
    const dismiss = () => { clearTimeout(tapTimer); viewer.remove(); updateVeil(); markRead(); }; // the chat is in view again

    close.addEventListener('click', event => { event.stopPropagation(); dismiss(); });
    viewer.addEventListener('pointerdown', event => {
      if (event.target.closest('button')) return;
      viewer.setPointerCapture?.(event.pointerId);
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (points.size === 1) {
        moved = false;
        downAt = Date.now();
        drag = { x: event.clientX, y: event.clientY, tx, ty };
      } else if (points.size === 2) {
        const [a, b] = [...points.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale, tx, ty, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        moved = true;
      }
    });
    viewer.addEventListener('pointermove', event => {
      if (!points.has(event.pointerId)) return;
      points.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch && points.size >= 2) {
        const [a, b] = [...points.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const c = center();
        const px = (pinch.mx - c.x - pinch.tx) / pinch.scale, py = (pinch.my - c.y - pinch.ty) / pinch.scale;
        scale = Math.min(MAX, Math.max(.6, pinch.scale * d / pinch.d));
        tx = mx - c.x - scale * px;
        ty = my - c.y - scale * py;
        apply(false);
      } else if (drag) {
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (Math.hypot(dx, dy) > 8) moved = true;
        if (scale > 1) {
          tx = drag.tx + dx;
          ty = drag.ty + dy;
          clamp();
          apply(false);
        } else if (moved) {
          // Swipe down (or up) to close.
          ty = dy;
          viewer.style.background = `rgb(0 0 0 / ${Math.max(.3, .88 - Math.abs(dy) / 500)})`;
          apply(false);
        }
      }
    });
    function end(event) {
      if (!points.delete(event.pointerId)) return;
      if (points.size === 1 && pinch) {
        // One finger left after a pinch: continue as a drag from here.
        pinch = null;
        const [p] = [...points.values()];
        drag = { x: p.x, y: p.y, tx, ty };
        return;
      }
      if (points.size) return;
      const wasPinch = !!pinch;
      pinch = null;
      drag = null;
      if (scale < 1 || wasPinch) {
        if (scale < 1.05) { scale = 1; tx = 0; ty = 0; }
        clamp();
        apply(true);
        return;
      }
      if (scale === 1 && moved) {
        if (Math.abs(ty) > 110) return dismiss();
        ty = 0;
        viewer.style.background = '';
        apply(true);
        return;
      }
      if (moved || Date.now() - downAt > 350) return;
      // Tap: double-tap zooms in/out, single tap closes.
      const now = Date.now();
      if (now - lastTap < 300) {
        clearTimeout(tapTimer);
        lastTap = 0;
        zoomAt(event.clientX, event.clientY, scale > 1 ? 1 : 2.5);
        apply(true);
      } else {
        lastTap = now;
        tapTimer = setTimeout(dismiss, 300);
      }
    }
    viewer.addEventListener('pointerup', end);
    viewer.addEventListener('pointercancel', end);
    viewer.addEventListener('wheel', event => {
      event.preventDefault();
      zoomAt(event.clientX, event.clientY, Math.min(MAX, Math.max(1, scale * Math.exp(-event.deltaY / 300))));
      apply(false);
    }, { passive: false });
  }

  // ---------- settings menu ----------

  // Two themes only; the choice is remembered on this device. Default: dark.
  function currentTheme() {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  }

  function setTheme(value) {
    document.documentElement.dataset.theme = value;
    try { localStorage.setItem(THEME, value); } catch {}
    document.querySelector('meta[name="theme-color"]').content = value === 'light' ? '#f3efe7' : '#1a1917';
  }

  // A settings row with a switch that shows whether it is on.
  function toggleItem(label, on, action) {
    const button = menuItem('', action);
    button.classList.add('toggle');
    button.setAttribute('role', 'menuitemcheckbox');
    button.setAttribute('aria-checked', String(on));
    const text = document.createElement('span');
    text.textContent = label;
    const knob = document.createElement('span');
    knob.className = 'switch';
    button.append(text, knob);
    return button;
  }

  // Message text size, kept on this phone only.
  const FONT_SIZES = [['small', '小'], ['', '标准'], ['large', '大']];
  function fontRow() {
    const row = document.createElement('div');
    row.className = 'font-row';
    const label = document.createElement('span');
    label.textContent = '字体大小';
    const choices = document.createElement('span');
    choices.className = 'segment';
    const current = document.documentElement.dataset.font || '';
    for (const [value, name] of FONT_SIZES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.setAttribute('aria-pressed', String(value === current));
      button.addEventListener('click', () => {
        if (value) document.documentElement.dataset.font = value; else delete document.documentElement.dataset.font;
        try { value ? localStorage.setItem(FONT, value) : localStorage.removeItem(FONT); } catch {}
        for (const other of choices.children) other.setAttribute('aria-pressed', String(other === button));
      });
      choices.append(button);
    }
    row.append(label, choices);
    return row;
  }

  function openSettings() {
    if (menu?.classList.contains('settings')) return closeMenu();
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'popover settings';
    menu.setAttribute('role', 'menu');
    more.setAttribute('aria-expanded', 'true');

    const group = label => { const head = document.createElement('p'); head.className = 'group'; head.textContent = label; menu.append(head); };
    const light = currentTheme() === 'light';
    group('外观');
    menu.append(toggleItem('深色模式', !light, () => { setTheme(light ? 'dark' : 'light'); closeMenu(); openSettings(); }));
    menu.append(fontRow());
    menu.append(menuItem('更换头像', () => { closeMenu(); openAvatars(); }));
    menu.append(menuItem('修改昵称', () => { closeMenu(); openNames(); }));

    group('隐私和提醒');
    const hasPin = !!savedPin();
    menu.append(toggleItem('进入密码', hasPin, () => { closeMenu(); hasPin ? removePin() : setPin(); }));
    if (pushSupported()) {
      const on = !!localStorage.getItem(PUSH_ID) && Notification.permission === 'granted';
      menu.append(toggleItem('通知', on, () => { closeMenu(); on ? disablePush() : enablePush(); }));
    }
    if (badgeSupported()) {
      const on = !!localStorage.getItem(BADGE);
      menu.append(toggleItem('图标角标', on, () => { closeMenu(); toggleBadge(!on); }));
    }
    // My own link, for re-adding the home-screen icon or moving to a new phone. It holds the key: never share it.
    const copy = menuItem('复制我的链接（重新添加或换手机用）', () => {
      const full = location.origin + location.pathname + location.search + location.hash;
      navigator.clipboard.writeText(full).then(() => {
        copy.textContent = '已复制。只存在自己备忘录里，别发给任何人';
      }, () => { copy.textContent = '复制失败，再点一次试试'; });
    });
    menu.append(document.createElement('hr'));
    menu.append(menuItem('更新记录', () => { closeMenu(); showChanges(CHANGES, `更新记录（当前 v${VERSION}）`); }));
    // Moving to a new phone: how to get in, and whether the stickers are safe yet.
    group('设备与备份');
    menu.append(copy);
    const backup = menuItem('表情备份', () => { backup.textContent = '表情备份 · 正在同步…'; syncStickers(true).then(showBackup); });
    const showBackup = async () => {
      const all = await loadStickers().catch(() => []);
      const saved = all.filter(s => s.cloud?.length && s.cloudOk).length;
      backup.textContent = !all.length ? '表情备份 · 还没有收藏表情'
        : saved === all.length ? `表情备份 · 全部 ${saved} 张已备份`
        : stickerSyncing ? `表情备份 · 正在上传，${saved}/${all.length} 已备份`
        : `表情备份 · ${saved}/${all.length} 已备份，还有 ${all.length - saved} 张没传上（点一下重试）`;
      if (stickerSyncing) stickerSyncing.then(() => { if (backup.isConnected) showBackup(); });
    };
    showBackup();
    menu.append(backup);
    menu.append(document.createElement('hr'));
    // Signing out forgets the link on this phone, so it takes a second tap.
    const out = menuItem('在这台设备上退出（紧急脱险）', () => {
      if (out.dataset.armed) return signOut();
      out.dataset.armed = '1';
      out.textContent = '确定退出？再点一次';
      outNote.hidden = false;
    }, true);
    const outNote = document.createElement('p');
    outNote.className = 'note warn-note';
    outNote.hidden = true;
    outNote.textContent = '退出后这台手机上会清掉：保存的链接、进入密码、聊天记录缓存、没发出去的消息、我的心情，并关闭通知和角标。对方手机和服务器上的消息不受影响，到时间照常自动消失。之后要重新打开链接才能进来。表情包收藏会保留。';
    menu.append(out, outNote);
    const info = document.createElement('p');
    info.className = 'note';
    info.textContent = '端到端加密：消息在手机上加密后才上传，只有你们两人的设备能解开。';
    menu.append(info);
    if (!matchMedia('(pointer: coarse)').matches) {
      const keys = document.createElement('p');
      keys.className = 'note';
      keys.textContent = 'Enter 发送 · Shift+Enter 换行 · 右键消息：回复、回应、撤回';
      menu.append(keys);
    }
    placeMenu(menu, more, true);
  }

  // Your own pictures only: the last two uploads stay here (on this device) to switch back to.
  const readRecentAvatars = () => {
    try { return (JSON.parse(localStorage.getItem(RECENT_AVATARS)) || []).filter(v => typeof v === 'string' && v.startsWith('data:image/jpeg;base64,')).slice(0, 2); } catch { return []; }
  };
  const rememberAvatar = value => {
    try { localStorage.setItem(RECENT_AVATARS, JSON.stringify([value, ...readRecentAvatars().filter(v => v !== value)].slice(0, 2))); } catch {}
  };

  function openAvatars() {
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'popover settings avatars';
    menu.style.width = 'min(19rem, calc(100% - 16px))';
    const grid = document.createElement('div');
    grid.className = 'avatar-grid';
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = '上传自己的图片，两边都能看到。最近上传的两张会留在这里，点一下就能换回去。';
    const choose = async value => {
      note.textContent = '保存中…';
      const previous = avatars[role];
      try {
        await saveConfig({ avatars: { ...avatars, [role]: value } });
        // The one being replaced stays in the list too, even if it was uploaded before the list existed.
        if (previous?.startsWith('data:image/jpeg;base64,')) rememberAvatar(previous);
        rememberAvatar(value);
        closeMenu();
      } catch {
        note.textContent = '保存失败，请稍后再试';
      }
    };
    // The one in use now counts as a recent upload too (set before this list existed, or on another device).
    const current = avatars[role];
    const recent = current?.startsWith('data:image/jpeg;base64,') ? [current, ...readRecentAvatars().filter(v => v !== current)].slice(0, 2) : readRecentAvatars();
    for (const value of recent) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pick';
      button.setAttribute('aria-pressed', String(value === current));
      const img = new Image();
      img.src = value;
      img.alt = '';
      button.append(img);
      button.addEventListener('click', () => { if (value !== current) choose(value); else closeMenu(); });
      grid.append(button);
    }
    const upload = document.createElement('button');
    upload.type = 'button';
    upload.className = 'pick upload';
    upload.setAttribute('aria-label', '上传图片');
    upload.textContent = '＋';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/*';
    file.hidden = true;
    upload.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      note.textContent = '处理中…';
      try { await choose(await squareThumb(file.files[0])); } catch { note.textContent = '这张图片读不了，换一张试试'; }
    });
    grid.append(upload, file);
    menu.append(grid, note);
    placeMenu(menu, more, true);
  }

  // Uploaded avatar: centre square, 160 px JPEG (a few KB), stored encrypted with the other settings.
  async function squareThumb(source) {
    const bitmap = await loadPicture(source);
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 160;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 160, 160);
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 160, 160);
    bitmap.close?.();
    return canvas.toDataURL('image/jpeg', .8);
  }

  function openNames() {
    closeMenu();
    menu = document.createElement('form');
    menu.className = 'popover settings';
    menu.style.width = 'min(20rem, calc(100% - 16px))';
    const field = (label, value) => {
      const wrapper = document.createElement('label');
      wrapper.style.cssText = 'display:grid;gap:.2rem;padding:.3rem .5rem;font-size:.8rem;color:var(--muted)';
      const input = document.createElement('input');
      input.maxLength = 30;
      input.value = value;
      input.style.cssText = 'font:inherit;font-size:16px;color:var(--text);background:var(--field);border:1px solid var(--field-line);border-radius:.5rem;padding:.4rem .6rem';
      wrapper.append(label, input);
      menu.append(wrapper);
      return input;
    };
    const mineInput = field('我的昵称', names[role]);
    const otherInput = field('对方的昵称', names[other]);
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = '保存';
    save.style.cssText = 'margin:.4rem .5rem .3rem;width:calc(100% - 1rem)';
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = '昵称加密保存，两边都能看到、都能改。';
    menu.append(save, note);
    menu.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      const next = { ...names, [role]: mineInput.value.trim(), [other]: otherInput.value.trim() };
      try {
        await saveNames(next);
        closeMenu();
      } catch {
        save.disabled = false;
        note.textContent = '保存失败，请稍后再试';
      }
    });
    placeMenu(menu, more, true);
    mineInput.focus();
  }

  more.hidden = false;
  more.addEventListener('click', openSettings);

  // ---------- PIN lock (this device only) ----------

  async function signOut() {
    // Emergency exit: the conversation leaves the screen at once, before anything else,
    // and no pending or later save may write it back while notifications are being turned off.
    leaving = true;
    clearTimeout(saveTimer);
    closeMenu();
    $('#messages').replaceChildren();
    document.body.classList.add('veiled');
    // Forget everything about the chat on this phone; keep only look (theme, font) and the version seen.
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('notes-') && ![THEME, FONT, 'notes-version', PUSH_ID, BADGE].includes(key)) localStorage.removeItem(key);
      }
      sessionStorage.clear();
    } catch {}
    await cacheDelete(cacheKey).catch(() => {});
    // Signed out = no more notifications or badge on this phone (waits at most 5 s for the network).
    if (localStorage.getItem(PUSH_ID) || localStorage.getItem(BADGE)) {
      setStatus('正在退出…', 'warn');
      await Promise.race([disablePush(), new Promise(resolve => setTimeout(resolve, 5000))]);
    }
    // Once more at the very end, in case anything slipped in during the wait.
    try { for (const key of Object.keys(localStorage)) if (key.startsWith('notes-') && ![THEME, FONT, 'notes-version'].includes(key)) localStorage.removeItem(key); } catch {}
    await cacheDelete(cacheKey).catch(() => {});
    location.replace(location.pathname + location.search);
  }

  const savedPin = () => {
    try { return JSON.parse(localStorage.getItem(PIN) || 'null'); } catch { return null; }
  };

  async function hashPin(pin, salt) {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 150000 }, material, 256);
    return toBase64(new Uint8Array(bits));
  }

  let pad = null;
  function closePad() {
    pad?.remove();
    pad = null;
  }

  // A 4-digit keypad over the whole chat. onDone(pin) returns true to close, or a message to show and retry.
  function showPad(title, onDone, { forgot = false, cancel = false } = {}) {
    closePad();
    const me = pad = document.createElement('div');
    pad.id = 'lock';
    const heading = document.createElement('p');
    heading.className = 'lock-title';
    heading.textContent = title;
    const dots = document.createElement('div');
    dots.className = 'lock-dots';
    for (let i = 0; i < 4; i++) dots.append(document.createElement('i'));
    const keys = document.createElement('div');
    keys.className = 'lock-keys';
    let entry = '';
    let busy = false;
    const show = () => [...dots.children].forEach((dot, i) => dot.classList.toggle('on', i < entry.length));
    me.press = async key => {
      if (busy) return;
      if (key === 'del') entry = entry.slice(0, -1);
      else if (/^\d$/.test(key) && entry.length < 4) entry += key;
      show();
      if (entry.length < 4) return;
      busy = true;
      const result = await onDone(entry);
      busy = false;
      if (result === true) { if (pad === me) closePad(); return; }
      entry = '';
      show();
      if (typeof result === 'string') heading.textContent = result;
      dots.classList.remove('shake');
      void dots.offsetWidth;
      dots.classList.add('shake');
    };
    for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'key';
      if (!key) { button.disabled = true; button.style.visibility = 'hidden'; }
      button.textContent = key === 'del' ? '⌫' : key;
      if (key === 'del') button.setAttribute('aria-label', '删除');
      button.addEventListener('click', () => me.press(key));
      keys.append(button);
    }
    pad.append(heading, dots, keys);
    if (forgot || cancel) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'link';
      link.textContent = cancel ? '取消' : '忘记密码';
      link.addEventListener('click', () => {
        if (cancel) return closePad();
        if (link.dataset.armed) return signOut();
        link.dataset.armed = '1';
        link.textContent = '再点一次：退出这台设备，之后需要重新粘贴链接';
      });
      pad.append(link);
    }
    $('#app').append(pad);
  }

  document.addEventListener('keydown', event => {
    if (!pad) return;
    if (/^\d$/.test(event.key)) pad.press(event.key);
    else if (event.key === 'Backspace') pad.press('del');
    else if (event.key === 'Escape' && !locked) closePad();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  function lock() {
    const pin = savedPin();
    if (!pin || locked) return;
    locked = true;
    closeMenu();
    $('#viewer')?.remove();
    draft.blur();
    showPad('输入密码', async entry => {
      if (await hashPin(entry, fromBase64(pin.s)) !== pin.h) {
        // Five wrong tries in a row (counted across reloads) = emergency exit, as if signed out by hand.
        const misses = (Number(localStorage.getItem(PIN_MISSES)) || 0) + 1;
        if (misses >= PIN_MAX_MISSES) { signOut(); return '已退出'; }
        try { localStorage.setItem(PIN_MISSES, String(misses)); } catch {}
        return `密码不对，还能试 ${PIN_MAX_MISSES - misses} 次`;
      }
      try { localStorage.removeItem(PIN_MISSES); } catch {}
      locked = false;
      setTimeout(announceUpdate, 250);
      onAttention();
      attentionBeat(); // looking again: the other side sees it at once
      return true;
    }, { forgot: true });
  }

  function setPin(title = '设置 4 位进入密码') {
    showPad(title, first => {
      showPad('再输入一次', async second => {
        if (second !== first) { setPin('两次不一样，请重新设置'); return true; }
        const salt = crypto.getRandomValues(new Uint8Array(16));
        try { localStorage.setItem(PIN, JSON.stringify({ s: toBase64(salt), h: await hashPin(second, salt) })); } catch {}
        return true;
      }, { cancel: true });
      return true;
    }, { cancel: true });
  }

  function removePin() {
    const pin = savedPin();
    if (!pin) return;
    showPad('输入当前密码', async entry => {
      if (await hashPin(entry, fromBase64(pin.s)) !== pin.h) return '密码不对，再试一次';
      try { localStorage.removeItem(PIN); } catch {}
      return true;
    }, { cancel: true });
  }

  // ---------- composer ----------

  // Grow the input with its text. Measuring forces a layout, so skip it while the text fits on one line.
  let draftLines = 1;
  function resize() {
    const multi = draft.value.includes('\n') || draft.value.length > 12;
    if (!multi && draftLines === 1) return;
    draft.style.height = 'auto';
    const height = draft.scrollHeight + 2;
    draft.style.height = height + 'px';
    draftLines = height > draft.clientHeight + 4 || multi ? 2 : 1;
    if (!draft.value) { draft.style.height = ''; draftLines = 1; }
  }

  const fileInput = $('#file');
  // Cleared before each pick so picking the same file again still works.
  function pickFile() { fileInput.value = ''; fileInput.click(); }
  $('#attach').addEventListener('click', () => pickFile());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    const type = file.type || (/\.(mov|mp4|m4v|webm)$/i.test(file.name) ? 'video/mp4' : 'image/jpeg');
    if (type.startsWith('video/')) {
      // A video is used straight from the picked file (only 5 s of it are read), not copied whole into memory.
      // The input is cleared when the next file is picked instead, so the file stays readable meanwhile.
      sendImage(file.type ? file : new File([file], file.name, { type }));
      return;
    }
    // Copy the photo into memory before anything else: on iPhone the picked file can become
    // unreadable once the input is reset, which left the preview stuck.
    try {
      sendImage(new File([await file.arrayBuffer()], file.name || 'photo.jpg', { type }));
    } catch {
      showError('这张图片无法读取，换一张试试');
    } finally {
      fileInput.value = '';
    }
  });
  draft.addEventListener('paste', event => {
    const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
    if (files.length) {
      event.preventDefault();
      files.slice(0, 9).forEach(file => sendImage(file, files.length === 1));
    }
  });

  // On a computer: drop pictures from a folder onto the chat (one shows the preview first, like picking it).
  const droppedImages = event => [...(event.dataTransfer?.files || [])].filter(file => /^(image|video)\//.test(file.type));
  $('#app').addEventListener('dragover', event => { if (event.dataTransfer?.types?.includes('Files')) event.preventDefault(); });
  $('#app').addEventListener('drop', event => {
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    if (locked) return;
    const files = droppedImages(event);
    const clip = files.find(file => file.type.startsWith('video/'));
    if (clip) return sendImage(clip);
    files.slice(0, 9).forEach(file => sendImage(file, files.length === 1));
  });

  form.addEventListener('submit', event => { event.preventDefault(); sendText(); });
  // Like a messenger app: sending keeps the keyboard up for the next message,
  // tapping or scrolling the conversation puts it away.
  const send = $('#send');
  const typing = () => document.activeElement === draft;
  send.addEventListener('mousedown', event => { if (typing()) event.preventDefault(); });
  send.addEventListener('touchend', event => {
    if (!typing()) return;
    event.preventDefault(); // no blur, no synthetic click
    const touch = event.changedTouches[0];
    const box = send.getBoundingClientRect();
    if (touch.clientX >= box.left && touch.clientX <= box.right && touch.clientY >= box.top && touch.clientY <= box.bottom) sendText();
  });
  panel.addEventListener('touchstart', () => { if (typing()) draft.blur(); }, { passive: true });
  panel.addEventListener('mousedown', () => { if (typing() && matchMedia('(pointer: coarse)').matches) draft.blur(); });
  draft.addEventListener('keydown', event => {
    // keyCode 229: Safari on a Mac reports the Enter that picks a Chinese/Japanese word as not composing.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !matchMedia('(pointer: coarse)').matches) {
      event.preventDefault();
      sendText();
    }
  });
  draft.addEventListener('input', resize);
  busy = () => [...pending.values()].some(p => p.state === 'sending');
  try { // a message being typed when the page switched to a new version
    const kept = sessionStorage.getItem(DRAFT_KEY);
    sessionStorage.removeItem(DRAFT_KEY);
    if (kept) { draft.value = kept; resize(); }
  } catch {}

  // ---------- attention ----------

  function onAttention() {
    updateVeil();
    render();
    if (focused()) poll();
    else schedule();
  }
  // A computer window coming to the front or going behind changes whether you're looking:
  // tell the other side (settled for a moment, so quick switching sends one update).
  let attentionTimer = 0;
  const attentionBeat = () => { clearTimeout(attentionTimer); attentionTimer = setTimeout(() => beat(false), 1500); };
  const look = () => { if (!attention) { attention = true; onAttention(); attentionBeat(); } };
  window.addEventListener('focus', () => { attention = true; onAttention(); attentionBeat(); });
  window.addEventListener('blur', () => { attention = false; onAttention(); attentionBeat(); });
  // Leaving a full-screen video: the chat is in view again, so check what can be marked read.
  for (const name of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(name, () => { updateVeil(); markRead(); });
  document.addEventListener('visibilitychange', () => {
    attention = document.visibilityState === 'visible';
    if (attention && hiddenSince && Date.now() - hiddenSince >= LOCK_AFTER) lock();
    onAttention();
    if (document.visibilityState === 'visible') {
      beat(hiddenSince && Date.now() - hiddenSince >= NEW_OPEN_AFTER);
      refreshPush();
      hiddenSince = 0;
    } else {
      hiddenSince = Date.now();
      beat(false); // tell the other side we left
    }
  });
  setInterval(() => { if (document.visibilityState === 'visible') beat(false); }, BEAT);
  window.addEventListener('online', () => { failures = 0; poll(); }); // network back: catch up at once
  document.addEventListener('pointerdown', look, true);
  document.addEventListener('keydown', look, true);
  veil.addEventListener('pointerdown', () => { window.focus(); attention = true; onAttention(); });
  setInterval(() => { sweep(); render(); updateHeader(); noteStreak(false); }, 30000);

  setTheme(currentTheme());
  updateHeader();
  form.hidden = false;
  setStatus('正在连接', 'warn');
  lock();
  refreshPush();
  if (await loadCache()) {
    render();
    scrollToBottom();
  }
  await poll();
  if (pinned) scrollToBottom(); // started reading older messages while it loaded: stay there
  setTimeout(() => syncStickers(true), 3000); // after the chat is up, never before
  beat(document.visibilityState === 'visible');
  announceUpdate();

  // ---------- update notes ----------

  function announceUpdate() {
    if (locked) return; // after the PIN
    let seen;
    try { seen = Number(localStorage.getItem(SEEN_VERSION)) || VERSION - 1; } catch { return; }
    if (seen >= VERSION) return;
    try { localStorage.setItem(SEEN_VERSION, String(VERSION)); } catch {}
    showChanges(CHANGES.filter(change => change.v > seen), '更新公告');
  }

  function showChanges(list, title) {
    $('#changes')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'changes';
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    const heading = document.createElement('h2');
    heading.textContent = title;
    card.append(heading);
    const body = document.createElement('div');
    body.className = 'card-body';
    for (const change of list) {
      const date = document.createElement('p');
      date.className = 'date';
      date.textContent = `v${change.v} · ${change.date}`;
      const items = document.createElement('ul');
      for (const text of change.items) {
        const item = document.createElement('li');
        item.textContent = text;
        items.append(item);
      }
      body.append(date, items);
    }
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.textContent = '知道了';
    const close = () => overlay.remove();
    ok.addEventListener('click', close);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    card.append(body, ok);
    overlay.append(card);
    $('#app').append(overlay);
  }
}
