<p align="center">
  <img src="./logo.svg" width="160" alt="chaoxing-face-auto logo" />
</p>

<p align="center">
  <a href="https://github.com/chanhaiguanwu/chaoxing-face-auto/stargazers"><img src="https://img.shields.io/github/stars/chanhaiguanwu/chaoxing-face-auto?style=flat-square" alt="Stars" /></a>
  <a href="https://github.com/chanhaiguanwu/chaoxing-face-auto/commits/main"><img src="https://img.shields.io/github/last-commit/chanhaiguanwu/chaoxing-face-auto?style=flat-square" alt="Last commit" /></a>
  <a href="https://github.com/chanhaiguanwu/chaoxing-face-auto/blob/main/LICENSE"><img src="https://img.shields.io/github/license/chanhaiguanwu/chaoxing-face-auto?style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/platform-Tampermonkey%20%7C%20ScriptCat-blue?style=flat-square" alt="Platform" />
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/chanhaiguanwu/chaoxing-face-auto/main/chaoxing-face-auto.user.js"><img src="https://img.shields.io/badge/%E7%82%B9%E5%87%BB%E5%AE%89%E8%A3%85-chaoxing--face--auto-black?style=for-the-badge" alt="点击安装" /></a>
</p>

<h1 align="center">chaoxing-face-auto</h1>

超星学习通全能自动化脚本：基于单张本地照片的 Canvas 动态虚拟视频流，免物理摄像头、免 OBS 虚拟驱动，全自动完成进课人脸识别、章节切换人脸识别与视频内每 10 分钟定时人脸监控，同时集成自选章节、单节多视频任务点顺序连播、防鼠标移出/切屏暂停与自动下一节。


## 快速开始

1. 安装 Tampermonkey 或 ScriptCat 扩展。
2. [点击安装脚本](https://raw.githubusercontent.com/chanhaiguanwu/chaoxing-face-auto/main/chaoxing-face-auto.user.js)
3. 打开学习通课程页，在左下角悬浮面板点「选择本人照片」，选一张正脸照片即可。

---


## 为什么会写这个脚本

刚开始准备考研没多久，就快到期末了，专业课还没开始复习，回过头一看网课进度还趴在原地。

本以为打开浏览器挂着慢慢听就行，结果现在的学习通简直把防挂机卷出了新高度：居然有人脸监控，鼠标移出一下浏览器就自动暂停，暂停完恢复还要扫脸；好不容易老实坐在电脑前，**每 10 分钟又准时弹一次人脸识别监控**——一节课几个视频任务点来回折腾，谁可能一天到晚像个门神一样死死盯在屏幕前面？本就不多的复习时间，全耗在等那个倒计时和凑脸框里了，纯纯消耗生命。

翻遍了 GitHub 和脚本站，各种老牌刷课工具只要一遇到这套「每 10 分钟强制人脸监控」就集体哑火，全网居然找不到一个能真正全自动过人脸的开源脚本。与其继续被折磨，不如自己动手拆一遍前端采集链路，把坑一个一个填平，然后干脆开源出来——**只希望能帮到同样在期末周被学习通人脸监控折磨得苦不堪言的同学们，把本该属于复习和休息的时间还给自己。**

---

## 一键安装

1. 浏览器安装扩展 **Tampermonkey** 或 **ScriptCat（脚本猫）**（Chrome / Edge 需在扩展详情页开启「允许运行用户脚本」）。
2. 点击下方直链安装脚本（支持自动检测版本更新）：

   [点击一键安装 chaoxing-face-auto.user.js](https://raw.githubusercontent.com/chanhaiguanwu/chaoxing-face-auto/main/chaoxing-face-auto.user.js)

3. 打开学习通课程页面，在左下角悬浮面板点击 **「选择本人照片」**，选一张光线均匀、五官清晰的正脸照片（只需选一次，脚本会通过 `GM_setValue` 跨子域永久保存）。

---

## 核心特性

### 1. 全场景虚拟摄像头过人脸
- **纯前端动态流合成**：拦截 `navigator.mediaDevices.getUserMedia` / `enumerateDevices` 与旧版 `navigator.getUserMedia`，基于本地照片合成 `640x480` 实时 `MediaStream`。
- **后台挂机不断帧**：使用 `setInterval`（20fps）驱动渲染，不依赖 `requestAnimationFrame`，切后台标签页或挂机时不会截出黑屏。
- **防重复 MD5 拦截**：叠加互质频率微呼吸动态与四角 `6x6` 不可见微色差像素，保证每次采集上传的 3 张采样图 MD5 两两互异。
- **全流程自动推进**：覆盖 `intoCourseFaceCollect`（进课）、`chapterFaceCollect`（切章）、`chapterVideoFaceCollect`（视频定时监控），自动处理二维码转网页摄像头、勾选协议、10 秒采样、提交比对并恢复播放。
- **长视频无感续期 + 卡死自愈**：每 8 分钟后台静默刷新 `#currentTime` 与 `#uploadEnc` 上传签名（不断视频进度），并内置 8 秒进度卡死看门狗，彻底解决长视频播超 20 分钟后卡在「正在比对，已完成100%」的问题。

### 2. 多视频任务点连刷与自由选章
- **自由选章跳转**：自动识别全课目录与每节剩余未完成任务点数，支持下拉选节并一键跳转。
- **单节多视频顺序连播**：自动扫描每节内的多个视频任务点（2~6 个或更多），按顺序逐个静音、切换播放器原生倍速（`1x` / `1.25x` / `1.5x` / `2x`）并起播，同时抑制同页多开冲突。
- **课中弹题与自动切节**：自动勾选提交视频内弹题，支持多卡片标签（`#dct1..N`）切换、自动跳过已完成章节以及全自动进入下一节。
- **三层防移出/切屏暂停**：在学习页顶层、卡片 iframe、视频 iframe 三层捕获阶段拦截窗口边界 `mouseout`、`blur` 与 `visibilitychange`，并通过静默 `AudioContext` + `Web Locks` 保活，在视频异常心跳弹窗（如 `code=1`）阻塞时自动静默刷新恢复。
- **后台全屏遮挡建议**：若在 Windows 下需要把其他软件/游戏**全屏盖住**学习通窗口挂机，建议在 Chrome 地址栏打开 `chrome://flags/#calculate-native-win-occlusion` 将其设为 `Disabled` 并重启浏览器，可彻底关闭系统窗口遮挡降频。

---

## 请作者喝杯续命咖啡

这个脚本从逆向调试、通宵抓包修复各种奇怪的后端报错，到重写界面全套打包，**全部免费开源、零广告、零付费墙**。

如果你在期末周靠它顺顺利利挂完了网课、省下了好几个小时去抱佛脚复习——如果手头宽裕，欢迎点个 **Star** 顺便请作者喝杯续命冰美式（纯属自愿，哪怕只是一块钱也是莫大的鼓励，能让我更有动力继续维护对抗下次更新）：

<p align="center">
  <img src="./donate-wechat.png" width="240" alt="微信赞赏码" />
</p>

---

## 隐私与安全说明

- **完全本地运行**：用户选择的照片仅保存在浏览器扩展本地存储（`GM_setValue` / `localStorage`）并在本地 Canvas 绘制，**绝不上传任何第三方服务器**，所有网络请求均直连超星官方域名。
- **开源可审计**：单一 `.user.js` 源码无任何混淆或远程动态加载代码。

## 免责声明

本项目仅用于 WebRTC / Canvas 媒体流兼容性研究与前端自动化技术学习交流，严禁用于任何商业用途或违规行为。使用前请确认符合所在平台的相关规定，因使用本脚本产生的一切后果由使用者自行承担。

## License

[MIT](./LICENSE)
