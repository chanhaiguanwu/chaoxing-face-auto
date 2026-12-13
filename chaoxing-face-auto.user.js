// ==UserScript==
// @name         学习通全能刷课 · 照片过人脸 + 自选章节 + 多视频连播助手
// @namespace    cx-virtual-face-auto
// @version      2.5.1
// @author       禅雾
// @license      MIT
// @description  使用单张本地照片合成动态虚拟摄像头视频流（背景融合 + 唯一帧指纹 + 后台不断帧），全自动完成进课/章节/每10分钟视频人脸采集，并支持自选章节、多视频任务点顺序连播、防鼠标移出/切屏暂停、倍速静音、课中弹题自动答题及自动下一节。
// @homepageURL  https://github.com/chanhaiguanwu/chaoxing-face-auto
// @supportURL   https://github.com/chanhaiguanwu/chaoxing-face-auto/issues
// @updateURL    https://raw.githubusercontent.com/chanhaiguanwu/chaoxing-face-auto/main/chaoxing-face-auto.user.js
// @downloadURL  https://raw.githubusercontent.com/chanhaiguanwu/chaoxing-face-auto/main/chaoxing-face-auto.user.js
// @match        *://*.chaoxing.com/*
// @match        https://*.chaoxing.com/*
// @match        http://*.chaoxing.com/*
// @include      *://*.chaoxing.com/*
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // 支持同页面热更新重载：先清理旧版本定时器和旧面板
  if (typeof pageWin.__CX_FACE_AUTO_CLEANUP__ === 'function') {
    try {
      pageWin.__CX_FACE_AUTO_CLEANUP__();
    } catch (e) {}
  }
  pageWin.__CX_FACE_AUTO_INSTALLED__ = true;

  const isTopWin = pageWin.top === pageWin;
  const isVideoFrame = /\/ananas\/modules\/video\//i.test(location.pathname);
  const isCardsFrame = /\/knowledge\/cards\b/i.test(location.pathname);
  const isCourseHome = /\/mycourse\/stu\b/i.test(location.pathname);
  const isStudyPage = /\/mycourse\/studentstudy\b/i.test(location.pathname);

  // ================= 存储与配置（保留照片键，配置升级至 v3） =================
  const STORE_CFG_KEY = 'cx_face_auto_cfg_v3';
  const STORE_IMG_KEY = 'cx_face_auto_photo_v1';

  function readStore(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(key, null);
        if (v !== null && v !== undefined) return v;
      }
    } catch (e) {}
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) return JSON.parse(raw);
    } catch (e) {}
    return fallback;
  }

  function writeStore(key, val) {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, val);
    } catch (e) {}
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  }

  const cfg = Object.assign(
    {
      enabled: true,
      autoClick: true,
      microMotion: true,
      fitMode: 'auto', // 'auto' | 'contain' | 'cover'
      mirror: false,
      maxFailRetry: 4,
      autoStudy: true,
      skipFinishedChapters: true,
      playbackRate: 2,
      muteVideo: true,
      autoNextChapter: true,
      antiPause: true
    },
    readStore(STORE_CFG_KEY, {})
  );

  function saveCfg() {
    writeStore(STORE_CFG_KEY, cfg);
  }

  // ================= 三层防鼠标移出/防切屏暂停保护（学习页顶层 + 卡片帧 + 视频帧） =================
  const antiPauseCleanupList = [];

  if (isStudyPage || isCardsFrame || isVideoFrame) {
    const installVisibilityLock = (docObj) => {
      if (!docObj) return;
      try {
        const proto = Object.getPrototypeOf(docObj) || Document.prototype;
        const rawHidden = Object.getOwnPropertyDescriptor(proto, 'hidden');
        const rawVis = Object.getOwnPropertyDescriptor(proto, 'visibilityState');
        const rawFocus = typeof docObj.hasFocus === 'function' ? docObj.hasFocus.bind(docObj) : () => true;

        Object.defineProperty(docObj, 'hidden', {
          get: () => (cfg.antiPause ? false : rawHidden && rawHidden.get ? rawHidden.get.call(docObj) : false),
          configurable: true
        });
        Object.defineProperty(docObj, 'visibilityState', {
          get: () => (cfg.antiPause ? 'visible' : rawVis && rawVis.get ? rawVis.get.call(docObj) : 'visible'),
          configurable: true
        });
        docObj.hasFocus = () => (cfg.antiPause ? true : rawFocus());
      } catch (e) {}
    };
    installVisibilityLock(document);
    if (pageWin.document && pageWin.document !== document) installVisibilityLock(pageWin.document);

    const captureStop = (e) => {
      if (!cfg.antiPause) return;
      const type = e.type;
      if (type === 'mouseout') {
        // 仅在鼠标真正离开浏览器窗口边界时截断，保留页面内常规 hover 交互
        if (!e.relatedTarget && !e.toElement) {
          e.stopImmediatePropagation();
        }
        return;
      }
      if (type === 'mouseleave') {
        if (
          e.target === pageWin ||
          e.target === window ||
          e.target === document ||
          e.target === document.documentElement ||
          e.target === document.body
        ) {
          e.stopImmediatePropagation();
        }
        return;
      }
      if (type === 'blur' || type === 'visibilitychange' || type === 'webkitvisibilitychange') {
        if (e.target === pageWin || e.target === window || e.target === document) {
          e.stopImmediatePropagation();
        }
      }
    };

    const hookEvents = ['mouseout', 'mouseleave', 'blur', 'visibilitychange', 'webkitvisibilitychange'];
    const targets = Array.from(new Set([pageWin, window, document, pageWin.document].filter(Boolean)));
    for (const tgt of targets) {
      for (const evtName of hookEvents) {
        tgt.addEventListener(evtName, captureStop, true);
        antiPauseCleanupList.push(() => tgt.removeEventListener(evtName, captureStop, true));
      }
    }

    // 包装 addEventListener，从注册源头拦截 studyControl 对 window/document 绑定的移出与失焦监听
    const patchAddListener = (protoOwner) => {
      if (!protoOwner || protoOwner.__cxAddListenerPatched__) return;
      const rawAdd = protoOwner.addEventListener;
      if (typeof rawAdd !== 'function') return;
      protoOwner.__cxAddListenerPatched__ = true;
      protoOwner.addEventListener = function (type, listener, options) {
        if (
          typeof listener === 'function' &&
          (this === pageWin || this === window || this === document || this === pageWin.document) &&
          (type === 'mouseout' || type === 'mouseleave' || type === 'blur' || type === 'visibilitychange' || type === 'webkitvisibilitychange')
        ) {
          if (listener === captureStop) {
            return rawAdd.call(this, type, listener, options);
          }
          const wrapped = function (ev) {
            if (cfg.antiPause) {
              if (type === 'mouseout' && ev && !ev.relatedTarget && !ev.toElement) return;
              if (type === 'mouseleave' && ev && (ev.target === pageWin || ev.target === window || ev.target === document || ev.target === document.documentElement || ev.target === document.body)) return;
              if (type === 'blur' || type === 'visibilitychange' || type === 'webkitvisibilitychange') return;
            }
            return listener.apply(this, arguments);
          };
          return rawAdd.call(this, type, wrapped, options);
        }
        return rawAdd.call(this, type, listener, options);
      };
    };

    patchAddListener(pageWin.EventTarget && pageWin.EventTarget.prototype);
    patchAddListener(pageWin);
    patchAddListener(document);
  }

  // ================= 静默 AudioContext + Web Lock 后台保活（防止窗口被遮挡/全屏覆盖时 Chrome 降频冻结） =================
  let keepAliveCtx = null;
  let keepAliveStarted = false;

  function ensureBackgroundKeepAlive() {
    if (!cfg.antiPause) return;
    try {
      if (!keepAliveStarted && navigator.locks && typeof navigator.locks.request === 'function') {
        keepAliveStarted = true;
        navigator.locks.request('cx_study_keepalive_lock', () => new Promise(() => {})).catch(() => {});
      }
    } catch (e) {}

    try {
      const AudioCtx = pageWin.AudioContext || pageWin.webkitAudioContext;
      if (!AudioCtx) return;
      if (!keepAliveCtx) {
        keepAliveCtx = new AudioCtx();
        const osc = keepAliveCtx.createOscillator();
        const gain = keepAliveCtx.createGain();
        gain.gain.value = 0.00001; // 极微弱近乎零振幅，完全无声且保持音频管线活跃
        osc.frequency.value = 1;
        osc.connect(gain);
        gain.connect(keepAliveCtx.destination);
        osc.start();
      }
      if (keepAliveCtx.state === 'suspended') {
        keepAliveCtx.resume().catch(() => {});
      }
    } catch (e) {}
  }

  if (isStudyPage || isVideoFrame) {
    const resumeOnGesture = () => ensureBackgroundKeepAlive();
    document.addEventListener('pointerdown', resumeOnGesture, { capture: true, passive: true });
    antiPauseCleanupList.push(() => {
      document.removeEventListener('pointerdown', resumeOnGesture, { capture: true });
      if (keepAliveCtx) {
        try {
          keepAliveCtx.close();
        } catch (e) {}
        keepAliveCtx = null;
      }
      keepAliveStarted = false;
    });
  }

  // ================= 照片加载与背景采样处理 =================
  let photoDataUrl = readStore(STORE_IMG_KEY, '');
  let loadedImage = null;
  let detectedBgColor = '#f4f6f9';
  let consecutiveFails = 0;

  function prepareImageAndBackground(img) {
    try {
      const iw = img.naturalWidth;
      const ih = img.naturalHeight;
      const tmp = document.createElement('canvas');
      tmp.width = iw;
      tmp.height = ih;
      const tctx = tmp.getContext('2d', { willReadFrequently: true });
      tctx.drawImage(img, 0, 0);

      const samplePts = [
        [2, 2],
        [iw - 3, 2],
        [Math.floor(iw / 2), 2],
        [2, Math.floor(ih * 0.25)],
        [iw - 3, Math.floor(ih * 0.25)]
      ];
      let rSum = 0, gSum = 0, bSum = 0, cnt = 0;
      for (const [sx, sy] of samplePts) {
        const px = tctx.getImageData(Math.max(0, sx), Math.max(0, sy), 1, 1).data;
        rSum += px[0];
        gSum += px[1];
        bSum += px[2];
        cnt++;
      }
      const rAvg = Math.round(rSum / cnt);
      const gAvg = Math.round(gSum / cnt);
      const bAvg = Math.round(bSum / cnt);
      detectedBgColor = `rgb(${rAvg}, ${gAvg}, ${bAvg})`;
    } catch (e) {
      detectedBgColor = '#ffffff';
    }
  }

  function reloadPhotoElement(dataUrl) {
    return new Promise((resolve) => {
      if (!dataUrl) {
        loadedImage = null;
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => {
        loadedImage = img;
        prepareImageAndBackground(img);
        resolve(img);
      };
      img.onerror = () => {
        loadedImage = null;
        resolve(null);
      };
      img.src = dataUrl;
    });
  }

  if (photoDataUrl) {
    reloadPhotoElement(photoDataUrl);
  }

  // ================= 虚拟摄像头 Canvas 合成器（setInterval 驱动 + 唯一帧底噪） =================
  const STREAM_W = 640;
  const STREAM_H = 480;
  const activeTimers = new Set();

  function createVirtualFaceStream() {
    const canvas = document.createElement('canvas');
    canvas.width = STREAM_W;
    canvas.height = STREAM_H;
    const ctx = canvas.getContext('2d', { alpha: false });

    const startTs = Date.now();
    let frameSeq = 0;
    let timerId = null;

    function drawFrame() {
      frameSeq++;
      const elapsed = (Date.now() - startTs) / 1000;
      ctx.save();
      ctx.fillStyle = loadedImage ? detectedBgColor : '#1e293b';
      ctx.fillRect(0, 0, STREAM_W, STREAM_H);

      if (loadedImage && loadedImage.naturalWidth > 0) {
        const iw = loadedImage.naturalWidth;
        const ih = loadedImage.naturalHeight;

        const scaleWave = cfg.microMotion ? 1.0 + Math.sin(elapsed * 1.73) * 0.008 : 1.0;
        const offsetX = cfg.microMotion ? Math.sin(elapsed * 1.13) * 2.2 : 0;
        const offsetY = cfg.microMotion ? Math.cos(elapsed * 1.47) * 2.2 : 0;
        const lightDelta = cfg.microMotion ? 100 + Math.sin(elapsed * 0.67) * 2.2 : 100;

        let baseScale;
        const anchorY = 0.5;
        if (cfg.fitMode === 'cover') {
          baseScale = Math.max(STREAM_W / iw, STREAM_H / ih);
        } else {
          baseScale = Math.min(STREAM_W / iw, STREAM_H / ih) * 0.92;
        }

        const drawW = iw * baseScale * scaleWave;
        const drawH = ih * baseScale * scaleWave;
        const drawX = (STREAM_W - drawW) / 2 + offsetX;
        const drawY = (STREAM_H - drawH) * anchorY + offsetY;

        if (cfg.mirror) {
          ctx.translate(STREAM_W, 0);
          ctx.scale(-1, 1);
        }
        ctx.filter = `brightness(${lightDelta.toFixed(2)}%)`;
        ctx.drawImage(loadedImage, drawX, drawY, drawW, drawH);
        ctx.filter = 'none';

        // 在四角外缘写入 4x4 微弱随机色差像素（缩放至 400x300 后仍完整保留，100% 保证任意两帧 MD5 绝不碰撞且肉眼不可见）
        const bgMatch = detectedBgColor.match(/\d+/g);
        const br = bgMatch ? Number(bgMatch[0]) : 250;
        const bg = bgMatch ? Number(bgMatch[1]) : 250;
        const bb = bgMatch ? Number(bgMatch[2]) : 250;
        const clamp = (n) => Math.max(0, Math.min(255, n));
        const corners = [
          [0, 0],
          [STREAM_W - 6, 0],
          [0, STREAM_H - 6],
          [STREAM_W - 6, STREAM_H - 6]
        ];
        for (let ci = 0; ci < corners.length; ci++) {
          const dr = Math.floor(Math.random() * 17) - 8;
          const dg = Math.floor(Math.random() * 17) - 8;
          const db = Math.floor(Math.random() * 17) - 8;
          ctx.fillStyle = `rgb(${clamp(br + dr)},${clamp(bg + dg)},${clamp(bb + db)})`;
          ctx.fillRect(corners[ci][0], corners[ci][1], 6, 6);
        }
      } else {
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 22px Microsoft YaHei, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('请在左下角助手面板选择本人人脸照片', STREAM_W / 2, STREAM_H / 2 - 10);
        ctx.font = '15px Microsoft YaHei, sans-serif';
        ctx.fillStyle = '#94a3b8';
        ctx.fillText('选择一次即可自动保存，全程自动完成识别', STREAM_W / 2, STREAM_H / 2 + 24);
      }
      ctx.restore();
    }

    drawFrame();
    timerId = pageWin.setInterval(drawFrame, 50);
    activeTimers.add(timerId);
    appendLog('虚拟视频流已启动（背景融合 + 唯一帧指纹）');

    const stream = canvas.captureStream(25);
    const vTracks = stream.getVideoTracks();
    vTracks.forEach((track) => {
      try {
        Object.defineProperty(track, 'label', {
          get: () => 'HD WebCam (Built-in)',
          configurable: true
        });
      } catch (e) {}
      const rawStop = track.stop.bind(track);
      track.stop = function () {
        if (timerId !== null) {
          pageWin.clearInterval(timerId);
          activeTimers.delete(timerId);
          timerId = null;
          appendLog('本次采集流已正常关闭，等待下次触发');
        }
        return rawStop();
      };
    });

    return stream;
  }

  // ================= 拦截 getUserMedia 与 enumerateDevices =================
  function installMediaHooks(targetWin) {
    if (!targetWin || !targetWin.navigator) return;
    const nav = targetWin.navigator;

    if (!nav.mediaDevices) {
      try {
        nav.mediaDevices = {};
      } catch (e) {}
    }

    const rawGetUserMedia =
      nav.mediaDevices && nav.mediaDevices.getUserMedia
        ? nav.mediaDevices.getUserMedia.bind(nav.mediaDevices)
        : null;

    const rawEnumerate =
      nav.mediaDevices && nav.mediaDevices.enumerateDevices
        ? nav.mediaDevices.enumerateDevices.bind(nav.mediaDevices)
        : null;

    async function hookedGetUserMedia(constraints) {
      const wantsVideo = !!(constraints && constraints.video);
      if (cfg.enabled && wantsVideo) {
        if (!loadedImage && photoDataUrl) {
          await reloadPhotoElement(photoDataUrl);
        }
        return createVirtualFaceStream();
      }
      if (rawGetUserMedia) {
        return rawGetUserMedia(constraints);
      }
      throw new Error('Native getUserMedia unavailable');
    }

    async function hookedEnumerateDevices() {
      let list = [];
      if (rawEnumerate) {
        try {
          list = await rawEnumerate();
        } catch (e) {}
      }
      if (!cfg.enabled) return list;
      const hasCam = list.some((d) => d.kind === 'videoinput');
      if (!hasCam) {
        list = list.concat([
          {
            deviceId: 'default',
            kind: 'videoinput',
            label: 'HD WebCam (Built-in)',
            groupId: 'cx-virtual-cam-group',
            toJSON() {
              return this;
            }
          }
        ]);
      }
      return list;
    }

    if (nav.mediaDevices) {
      try {
        Object.defineProperty(nav.mediaDevices, 'getUserMedia', {
          value: hookedGetUserMedia,
          writable: true,
          configurable: true
        });
      } catch (e) {
        nav.mediaDevices.getUserMedia = hookedGetUserMedia;
      }

      try {
        Object.defineProperty(nav.mediaDevices, 'enumerateDevices', {
          value: hookedEnumerateDevices,
          writable: true,
          configurable: true
        });
      } catch (e) {
        nav.mediaDevices.enumerateDevices = hookedEnumerateDevices;
      }
    }

    const legacyHook = function (constraints, onSuccess, onError) {
      hookedGetUserMedia(constraints).then(onSuccess, onError);
    };
    ['getUserMedia', 'webkitGetUserMedia', 'mozGetUserMedia', 'msGetUserMedia'].forEach((fn) => {
      if (fn in nav || fn === 'getUserMedia') {
        try {
          nav[fn] = legacyHook;
        } catch (e) {}
      }
    });
  }

  installMediaHooks(pageWin);
  if (window !== pageWin) installMediaHooks(window);

  // ================= 通用 DOM 可见性与安全点击 =================
  const clickCooldown = new WeakMap();

  function isVisible(el, ignoreSelfOpacity = false) {
    if (!el) return false;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const st = pageWin.getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      if (!(ignoreSelfOpacity && cur === el) && Number(st.opacity) === 0) return false;
      cur = cur.parentElement;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function safeClick(el, label, cooldownMs = 2800, ignoreSelfOpacity = false) {
    if (!el || !isVisible(el, ignoreSelfOpacity)) return false;
    if (el.classList.contains('disabled') || el.disabled) return false;
    const now = Date.now();
    const last = clickCooldown.get(el) || 0;
    if (now - last < cooldownMs) return false;
    clickCooldown.set(el, now);
    if (label) appendLog(`自动操作: ${label}`);
    el.click();
    return true;
  }

  function valOf(id) {
    const el = document.getElementById(id);
    return el ? String(el.value || '').trim() : '';
  }

  function isFaceModalActive() {
    const selectors = [
      '.maskDiv',
      '.maskDiv1',
      '.chapterVideoFaceMaskDiv',
      '.chapterVideoFaceQrMaskDiv',
      '.faceCollectStartPop',
      '.faceCollectStartPop1',
      '.recordSuccessPop',
      '.recordSuccessPop1',
      '.faceLogProgressPop',
      '.faceLogProgressPop1',
      '.compareSuccessPop',
      '.compareSuccessPop1',
      '.faceCheckFailPop',
      '.faceCheckFailPopByVideo',
      '.faceCheckFailPop4'
    ];
    for (const sel of selectors) {
      const list = document.querySelectorAll(sel);
      for (const el of list) {
        if (isVisible(el)) return true;
      }
    }
    return false;
  }

  // ================= 视频子 iframe 异常弹窗无阻塞自愈（防 code=1 等心跳 403 锁死页面） =================
  if (isVideoFrame) {
    try {
      const rawVAlert = pageWin.alert ? pageWin.alert.bind(pageWin) : null;
      if (rawVAlert && !pageWin.alert.__cxVideoAlertHooked__) {
        const hookedVAlert = function (msg) {
          const text = String(msg || '');
          if (cfg.autoStudy && /视频播放异常|请刷新重试|服务繁忙|code=/.test(text)) {
            try {
              console.warn('[CX-AUTO] 捕获视频异常弹窗，2秒后自动刷新恢复:', text);
            } catch (e) {}
            if (!pageWin.__cxReloadScheduled__) {
              pageWin.__cxReloadScheduled__ = true;
              pageWin.setTimeout(() => {
                try {
                  pageWin.top.location.reload();
                } catch (e) {
                  location.reload();
                }
              }, 2000);
            }
            return;
          }
          return rawVAlert(msg);
        };
        hookedVAlert.__cxVideoAlertHooked__ = true;
        pageWin.alert = hookedVAlert;
      }
    } catch (e) {}
  }

  // ================= 后台无感续期上传签名 + 卡100%自动自愈看门狗 =================
  let tokenRefreshPromise = null;
  let lastTokenRefreshAt = 0;
  let progressStuckSince = 0;
  let progressRecoverCount = 0;

  async function refreshUploadToken(force = false) {
    const timeEl = document.getElementById('currentTime');
    const encEl = document.getElementById('uploadEnc');
    if (!timeEl || !encEl) return false;

    const curTs = Number(timeEl.value || 0);
    const ageMs = curTs > 0 ? Date.now() - curTs : 99999999;
    // 超过 8 分钟或强制刷新时，后台静默拉取当前页最新签名（不刷新页面、不中断视频进度）
    if (!force && ageMs < 8 * 60 * 1000) return true;
    if (!force && Date.now() - lastTokenRefreshAt < 60 * 1000) return true;
    if (tokenRefreshPromise) return tokenRefreshPromise;

    tokenRefreshPromise = (async () => {
      try {
        const resp = await fetch(location.href, { credentials: 'include' });
        if (!resp.ok) return false;
        const html = await resp.text();
        const mTime =
          html.match(/id=["']currentTime["'][^>]*value=["'](\d+)["']/i) ||
          html.match(/value=["'](\d+)["'][^>]*id=["']currentTime["']/i);
        const mEnc =
          html.match(/id=["']uploadEnc["'][^>]*value=["']([a-f0-9]+)["']/i) ||
          html.match(/value=["']([a-f0-9]+)["'][^>]*id=["']uploadEnc["']/i);
        const mUid =
          html.match(/id=["']uploadUid["'][^>]*value=["'](\d+)["']/i) ||
          html.match(/value=["'](\d+)["'][^>]*id=["']uploadUid["']/i);

        if (mTime && mEnc) {
          timeEl.value = mTime[1];
          encEl.value = mEnc[1];
          const uidEl = document.getElementById('uploadUid');
          if (uidEl && mUid) uidEl.value = mUid[1];
          lastTokenRefreshAt = Date.now();
          appendLog('已后台静默续期上传签名（长视频不断播）');
          return true;
        }
      } catch (e) {}
      return false;
    })();

    try {
      return await tokenRefreshPromise;
    } finally {
      tokenRefreshPromise = null;
    }
  }

  function installNonBlockingFaceAlert() {
    try {
      if (typeof pageWin.alert === 'function' && !pageWin.alert.__cxNonBlockAlert__) {
        const rawAlert = pageWin.alert.bind(pageWin);
        const wrappedAlert = function (msg) {
          const text = String(msg || '');
          if (
            cfg.enabled &&
            cfg.autoClick &&
            /图片信息出错|参数不全|处理遇到错误|重新人脸识别/.test(text) &&
            isFaceModalActive()
          ) {
            appendLog(`捕获人脸异常提示（已静默处理，自动重试）: ${text}`);
            return;
          }
          return rawAlert(msg);
        };
        wrappedAlert.__cxNonBlockAlert__ = true;
        pageWin.alert = wrappedAlert;
      }
    } catch (e) {}
  }

  // ================= 全场景人脸弹窗自动推进器 =================
  function tickFaceAutomation() {
    if (!cfg.enabled || !cfg.autoClick) return;
    if (!photoDataUrl || !loadedImage) return;

    installNonBlockingFaceAlert();

    // 看门狗：检测是否卡死在「正在比对，已完成100%。请勿关闭」超过 8 秒
    const progVideo = document.querySelector('.faceLogProgressPop1');
    const progCourse = document.querySelector('.faceLogProgressPop');
    const progVideoVis = progVideo && isVisible(progVideo);
    const progCourseVis = progCourse && isVisible(progCourse);
    if (progVideoVis || progCourseVis) {
      if (!progressStuckSince) {
        progressStuckSince = Date.now();
      } else if (Date.now() - progressStuckSince > 8000) {
        progressStuckSince = 0;
        if (progressRecoverCount >= cfg.maxFailRetry) {
          updateStatusText('比对连续异常达上限，请刷新页面或检查照片', '#ef4444');
          return;
        }
        progressRecoverCount++;
        appendLog(`检测到比对进度卡住，正在强制续期签名并自动重采 (${progressRecoverCount}/${cfg.maxFailRetry})`);
        refreshUploadToken(true).finally(() => {
          if (progVideoVis && progVideo) {
            progVideo.style.display = 'none';
            const pcMask = document.querySelector('.chapterVideoFaceMaskDiv');
            if (pcMask) pcMask.style.display = 'block';
            const startBtn = document.querySelector('.faceCollectStartVideo');
            if (startBtn) {
              startBtn.classList.remove('disabled');
              startBtn.disabled = false;
            }
          } else if (progCourseVis && progCourse) {
            progCourse.style.display = 'none';
            const retryBtn = document.querySelector('.againFaceCollect');
            if (retryBtn) {
              const failPop = retryBtn.closest('.maskDiv');
              if (failPop) failPop.style.display = 'block';
            }
          }
        });
      }
      return;
    } else {
      progressStuckSince = 0;
    }

    const qrMask = document.querySelector('.chapterVideoFaceQrMaskDiv');
    if (qrMask && isVisible(qrMask)) {
      const switchBtn = Array.from(qrMask.querySelectorAll('a, button, span, div')).find(
        (n) =>
          n.children.length === 0 &&
          /电脑|网页|摄像头|PC/i.test(n.textContent || '') &&
          isVisible(n)
      );
      if (switchBtn) {
        safeClick(switchBtn, '从二维码扫码切换为网页摄像头识别', 3000);
        return;
      }
      const pcMask = document.querySelector('.chapterVideoFaceMaskDiv');
      if (pcMask) {
        qrMask.style.display = 'none';
        pcMask.style.display = 'block';
        appendLog('已将定时二维码弹窗切换为本地摄像头采集模式');
        return;
      }
    }

    const checkboxes = document.querySelectorAll(
      '#updateReadTreatyCheck, .maskDiv input[type="checkbox"], .maskDiv1 input[type="checkbox"], .chapterVideoFaceMaskDiv input[type="checkbox"]'
    );
    for (const cb of checkboxes) {
      if (isVisible(cb, true) && !cb.checked) {
        safeClick(cb, '勾选人脸识别授权协议', 1500, true);
        return;
      }
    }

    // 开启采集前确保上传签名在 8 分钟新鲜期内（防止长视频播放超 20 分钟后签名过期报图片信息出错）
    const startBtnVideo = document.querySelector('.faceCollectStartVideo');
    if (startBtnVideo && isVisible(startBtnVideo) && !startBtnVideo.classList.contains('disabled')) {
      const curTs = Number(valOf('currentTime') || 0);
      if (curTs > 0 && Date.now() - curTs > 8 * 60 * 1000) {
        refreshUploadToken(true);
        return;
      }
      if (safeClick(startBtnVideo, '开启视频定时人脸采集', 3500)) return;
    }

    const startBtnCourse = document.querySelector('.faceCollectStart');
    if (startBtnCourse && isVisible(startBtnCourse) && !startBtnCourse.classList.contains('disabled')) {
      const curTs = Number(valOf('currentTime') || 0);
      if (curTs > 0 && Date.now() - curTs > 8 * 60 * 1000) {
        refreshUploadToken(true);
        return;
      }
      if (safeClick(startBtnCourse, '开启课程人脸采集', 3500)) return;
    }

    const recBtnVideo = document.querySelector('.faceStartRecord1');
    if (safeClick(recBtnVideo, '开始10秒视频定时采样', 13000)) return;

    const recBtnCourse = document.querySelector('.faceStartRecord');
    if (safeClick(recBtnCourse, '开始10秒进课人脸采样', 13000)) return;

    // 4. 10秒采样完成、3张截图均有且两两互不相同才提交（任意两张 MD5 相同都会触发服务端报「用户图片信息出错」）
    const submitBtnVideo = document.querySelector('.recordSubmitBtn1');
    if (submitBtnVideo && isVisible(submitBtnVideo)) {
      const ok1 = valOf('imgObjectIdByVideo1');
      const ok2 = valOf('imgObjectIdByVideo2');
      const ok3 = valOf('imgObjectIdByVideo3');
      if (ok1 && ok2 && ok3 && ok1 !== ok2 && ok2 !== ok3 && ok1 !== ok3) {
        if (safeClick(submitBtnVideo, '提交视频定时人脸采样结果', 6000)) return;
      } else {
        const reRec1 = document.querySelector('.recordSuccessPop1 .recordAgainBtn, .recordAgainBtn1');
        safeClick(reRec1, '采样图异常或存在重复MD5，自动重新采样', 6000);
        return;
      }
    }

    const submitBtnCourse = document.querySelector('.recordSubmitBtn');
    if (submitBtnCourse && isVisible(submitBtnCourse)) {
      const ok1 = valOf('imgObjectId1');
      const ok2 = valOf('imgObjectId2');
      const ok3 = valOf('imgObjectId3');
      if (ok1 && ok2 && ok3 && ok1 !== ok2 && ok2 !== ok3 && ok1 !== ok3) {
        if (safeClick(submitBtnCourse, '提交课程人脸采样结果', 6000)) return;
      } else {
        const reRec = document.querySelector('.recordAgainBtn');
        safeClick(reRec, '采样图异常或存在重复MD5，自动重新采样', 6000);
        return;
      }
    }

    const okContinue1 = document.querySelector(
      '.compareSuccessPop1 .goToChapterBtn1, .compareSuccessPop1 .compareSuccessBtu'
    );
    if (okContinue1 && isVisible(okContinue1)) {
      consecutiveFails = 0;
      progressRecoverCount = 0;
      safeClick(okContinue1, '定时人脸通过，立即恢复视频学习', 2500);
      return;
    }

    const okContinue = document.querySelector(
      '.compareSuccessPop .goToChapterBtn, .compareSuccessPop .compareSuccessBtu'
    );
    if (okContinue && isVisible(okContinue)) {
      consecutiveFails = 0;
      progressRecoverCount = 0;
      safeClick(okContinue, '人脸比对通过，进入课程学习', 2500);
      return;
    }

    const retryVideo = document.querySelector('.againFaceCollectVideo');
    if (retryVideo && isVisible(retryVideo)) {
      if (consecutiveFails < cfg.maxFailRetry) {
        consecutiveFails++;
        safeClick(retryVideo, `定时识别重试 (${consecutiveFails}/${cfg.maxFailRetry})`, 6000);
      } else {
        updateStatusText('连续未通过达上限，请核对照片是否与本人档案照一致', '#ef4444');
      }
      return;
    }

    const retryCourse = document.querySelector('.againFaceCollect');
    if (retryCourse && isVisible(retryCourse)) {
      if (consecutiveFails < cfg.maxFailRetry) {
        consecutiveFails++;
        safeClick(retryCourse, `进课识别重试 (${consecutiveFails}/${cfg.maxFailRetry})`, 6000);
      } else {
        updateStatusText('连续未通过达上限，请核对照片是否与本人档案照一致', '#ef4444');
      }
    }
  }

  // ================= 章节读取、多视频任务点扫描与自动播放 =================
  let studyState = {
    manualVideoIndex: null,
    lastChapterSig: '',
    chapterSwitchAt: 0,
    emptyWaitSince: 0,
    videoEndedAt: 0,
    lastPlayLogKey: '',
    lastQuizLogAt: 0,
    tabVisited: new Set()
  };

  function getCatalogChapters() {
    // 1. 学习页面左侧目录: div.posCatalog_select[id^="cur"]
    const studyNodes = Array.from(document.querySelectorAll('.posCatalog_select[id^="cur"]'));
    if (studyNodes.length > 0) {
      return studyNodes.map((node, idx) => {
        const nameEl = node.querySelector('.posCatalog_name');
        const unfinishInput = node.querySelector('input.jobUnfinishCount');
        const completedIcon = node.querySelector('.icon_Completed');
        const rawTitle = nameEl ? nameEl.innerText.replace(/\s+/g, ' ').trim() : `第 ${idx + 1} 节`;
        const unfinishCount = unfinishInput ? parseInt(unfinishInput.value || '0', 10) || 0 : 0;
        const finished = !!completedIcon || (unfinishInput ? unfinishCount === 0 : false);
        return {
          index: idx,
          id: node.id,
          title: rawTitle,
          active: node.classList.contains('posCatalog_active'),
          unfinishCount,
          finished,
          clickTarget: nameEl || node
        };
      });
    }

    // 2. 课程目录主页 (mooc2-ans/mycourse/stu): .chapter_item
    const homeNodes = Array.from(document.querySelectorAll('.chapter_item'));
    if (homeNodes.length > 0) {
      return homeNodes
        .filter((n) => n.querySelector('.catalog_name, .chapter_name, a'))
        .map((node, idx) => {
          const sbar = node.querySelector('.catalog_sbar');
          const nameEl = node.querySelector('.catalog_name, .chapter_name, a');
          const orange = node.querySelector('.orangeNew');
          const completedIcon = node.querySelector('.icon_Completed');
          const titlePrefix = sbar ? sbar.innerText.trim() + ' ' : '';
          const titleBody = nameEl ? nameEl.innerText.replace(/\s+/g, ' ').trim() : `第 ${idx + 1} 节`;
          const unfinishCount = orange ? parseInt(orange.innerText.trim() || '0', 10) || 0 : 0;
          const finished = !!completedIcon || (orange ? unfinishCount === 0 : false);
          return {
            index: idx,
            id: node.id || 'home_' + idx,
            title: (titlePrefix + titleBody).trim(),
            active: false,
            unfinishCount,
            finished,
            clickTarget: nameEl || node
          };
        });
    }
    return [];
  }

  function jumpToChapterById(chapterDomId, reason = '切换章节') {
    const list = getCatalogChapters();
    const target = list.find((c) => c.id === chapterDomId);
    if (!target || !target.clickTarget) return false;
    studyState.manualVideoIndex = null;
    studyState.emptyWaitSince = 0;
    studyState.videoEndedAt = 0;
    studyState.tabVisited.clear();
    studyState.chapterSwitchAt = Date.now();
    appendLog(`${reason}: ${target.title}`);
    target.clickTarget.click();
    return true;
  }

  function goToNextChapter(preferUnfinished) {
    const list = getCatalogChapters();
    if (list.length > 0) {
      const curIdx = list.findIndex((c) => c.active);
      let nextItem = null;
      if (preferUnfinished) {
        for (let i = curIdx + 1; i < list.length; i++) {
          if (!list[i].finished) {
            nextItem = list[i];
            break;
          }
        }
        if (!nextItem) {
          for (let i = 0; i <= curIdx && i < list.length; i++) {
            if (!list[i].finished && i !== curIdx) {
              nextItem = list[i];
              break;
            }
          }
        }
      } else if (curIdx >= 0 && curIdx + 1 < list.length) {
        nextItem = list[curIdx + 1];
      } else if (curIdx === -1) {
        nextItem = list[0];
      }

      if (nextItem) {
        return jumpToChapterById(nextItem.id, '进入下一节');
      }

      if (preferUnfinished) {
        cfg.autoStudy = false;
        saveCfg();
        refreshStudyControlsUI();
        updateStudyProgressText('全部章节任务点已完成！', '#10b981');
        appendLog('全课程未完成章节已全部刷完，已自动暂停');
        return false;
      }
    }

    const nextBtn = document.querySelector('#prevNextFocusNext, .nextChapter');
    if (nextBtn && isVisible(nextBtn)) {
      studyState.manualVideoIndex = null;
      studyState.emptyWaitSince = 0;
      studyState.videoEndedAt = 0;
      studyState.tabVisited.clear();
      studyState.chapterSwitchAt = Date.now();
      appendLog('自动点击页面「下一节」按钮');
      nextBtn.click();
      return true;
    }
    return false;
  }

  function getMainCardsDoc() {
    const mainIf = document.getElementById('iframe') || document.querySelector('iframe[src*="knowledge/cards"]');
    if (!mainIf) return null;
    try {
      return mainIf.contentDocument || (mainIf.contentWindow && mainIf.contentWindow.document) || null;
    } catch (e) {
      return null;
    }
  }

  function collectVideoTasks() {
    const doc = getMainCardsDoc();
    if (!doc) return [];
    const wraps = Array.from(doc.querySelectorAll('.ans-attach-ct'));
    const tasks = [];
    for (const w of wraps) {
      const vif = w.querySelector('iframe.ans-insertvideo-online, iframe[src*="/modules/video/"]');
      if (!vif) continue;
      let vdoc = null;
      let vwin = null;
      let videoEl = null;
      try {
        vwin = vif.contentWindow;
        vdoc = vif.contentDocument || (vwin && vwin.document);
        if (vdoc) videoEl = vdoc.querySelector('video');
      } catch (e) {}
      tasks.push({
        idx: tasks.length,
        wrap: w,
        iframe: vif,
        vwin,
        vdoc,
        videoEl,
        finished: w.classList.contains('ans-job-finished')
      });
    }
    return tasks;
  }

  function handleInVideoQuiz(vdoc) {
    if (!vdoc) return false;
    const quizBox = vdoc.querySelector('.ans-videoquiz, .tkTopic, #tkTopic');
    if (!quizBox || !isVisibleInDoc(vdoc, quizBox)) return false;

    const opts = Array.from(quizBox.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
    if (opts.length > 0) {
      const checked = opts.some((o) => o.checked);
      if (!checked) {
        opts[0].click();
      }
      const subBtn = quizBox.querySelector('a, button, input[type="button"], .ans-videoquiz-submit');
      if (subBtn && Date.now() - studyState.lastQuizLogAt > 3000) {
        studyState.lastQuizLogAt = Date.now();
        subBtn.click();
        appendLog('检测到视频课中弹题，已自动作答提交');
      }
      return true;
    }
    return false;
  }

  function isVisibleInDoc(doc, el) {
    if (!doc || !el) return false;
    const win = doc.defaultView || pageWin;
    const st = win.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function applyPlaybackRate(task, targetRate) {
    const { vdoc, vwin, videoEl } = task;
    if (!videoEl) return;
    try {
      videoEl.muted = !!cfg.muteVideo;
    } catch (e) {}

    try {
      if (Math.abs(videoEl.playbackRate - targetRate) > 0.05) {
        // 先尝试触发官方倍速菜单（避免仅改属性被官方脚本拉回 1x）
        if (vdoc) {
          const items = Array.from(vdoc.querySelectorAll('.vjs-playback-rate .vjs-menu-item'));
          const match = items.find((item) => {
            const txt = (item.innerText || '').trim();
            return txt.startsWith(String(targetRate) + 'x');
          });
          if (match) match.click();
        }
        if (vwin && typeof vwin.videojs === 'function') {
          try {
            const p = vwin.videojs('video');
            if (p && typeof p.playbackRate === 'function') p.playbackRate(targetRate);
          } catch (e) {}
        }
        videoEl.playbackRate = targetRate;
      }
    } catch (e) {}
  }

  function startTaskPlayback(task, totalCount) {
    const { wrap, vdoc, vwin, videoEl, idx } = task;
    if (!videoEl) return;

    try {
      wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {}

    if (handleInVideoQuiz(vdoc)) return;

    applyPlaybackRate(task, Number(cfg.playbackRate) || 2);

    if (videoEl.ended) return;

    if (videoEl.paused) {
      let played = false;
      if (vdoc) {
        const bigPlay = vdoc.querySelector('.vjs-big-play-button');
        if (bigPlay && isVisibleInDoc(vdoc, bigPlay)) {
          bigPlay.click();
          played = true;
        }
      }
      if (!played && vwin && typeof vwin.videojs === 'function') {
        try {
          const p = vwin.videojs('video');
          if (p && typeof p.play === 'function') {
            p.play();
            played = true;
          }
        } catch (e) {}
      }
      videoEl.play().catch(() => {});

      const logKey = `${studyState.lastChapterSig}#${idx}`;
      if (studyState.lastPlayLogKey !== logKey) {
        studyState.lastPlayLogKey = logKey;
        appendLog(`开始播放第 ${idx + 1}/${totalCount} 个视频任务点 (${cfg.playbackRate}x)`);
      }
    }
  }

  function trySwitchNextCardTab() {
    const tabs = Array.from(document.querySelectorAll('.prev_ul li[id^="dct"], .tabtags span[id^="dct"]'));
    if (tabs.length <= 1) return false;
    const activeIdx = tabs.findIndex((t) => t.classList.contains('active'));
    for (let i = activeIdx + 1; i < tabs.length; i++) {
      const tid = tabs[i].id || String(i);
      if (!studyState.tabVisited.has(tid)) {
        studyState.tabVisited.add(tid);
        studyState.manualVideoIndex = null;
        studyState.emptyWaitSince = 0;
        studyState.videoEndedAt = 0;
        studyState.chapterSwitchAt = Date.now();
        appendLog(`本卡片视频已完成，切换顶部标签页 (${tabs[i].innerText.trim() || i + 1})`);
        tabs[i].click();
        return true;
      }
    }
    return false;
  }

  function tickStudyAutomation() {
    if (isCourseHome) {
      const homeList = getCatalogChapters();
      if (homeList.length > 0) {
        const unfin = homeList.filter((c) => !c.finished).length;
        updateStudyProgressText(
          unfin > 0 ? `课程目录 · 共 ${homeList.length} 节（待完成 ${unfin} 节）` : `课程目录 · 全部 ${homeList.length} 节已完成`,
          unfin > 0 ? '#141413' : '#059669'
        );
      }
      return;
    }
    if (!isStudyPage) return;

    const chapters = getCatalogChapters();
    const activeChapter = chapters.find((c) => c.active);
    const curChapSig = activeChapter ? activeChapter.id : valOf('curChapterId');
    if (curChapSig && curChapSig !== studyState.lastChapterSig) {
      studyState.lastChapterSig = curChapSig;
      studyState.manualVideoIndex = null;
      studyState.emptyWaitSince = 0;
      studyState.videoEndedAt = 0;
      studyState.lastPlayLogKey = '';
      studyState.tabVisited.clear();
      refreshChapterDropdownUI(chapters);
    }

    const tasks = collectVideoTasks();
    const finishedCount = tasks.filter((t) => t.finished).length;

    // 选择当前应关注的目标视频
    let targetTask = null;
    if (
      studyState.manualVideoIndex !== null &&
      tasks[studyState.manualVideoIndex] &&
      !tasks[studyState.manualVideoIndex].finished
    ) {
      targetTask = tasks[studyState.manualVideoIndex];
    } else {
      studyState.manualVideoIndex = null;
      targetTask = tasks.find((t) => !t.finished) || null;
    }

    // 同步底部进度文本（使用暖纸浅底高对比度配色）
    const chapTitle = activeChapter ? activeChapter.title : '当前小节';
    if (tasks.length === 0) {
      updateStudyProgressText(`${chapTitle} · 本卡无视频或加载中`, '#78756e');
    } else if (targetTask) {
      const v = targetTask.videoEl;
      const pct =
        v && v.duration && v.duration > 0
          ? ` ${Math.min(100, Math.round((v.currentTime / v.duration) * 100))}%`
          : '';
      updateStudyProgressText(
        `${chapTitle} · 视频 ${finishedCount}/${tasks.length} 完成 (第${targetTask.idx + 1}个${pct})`,
        '#141413'
      );
    } else {
      updateStudyProgressText(`${chapTitle} · 本节 ${tasks.length} 个视频全部完成`, '#059669');
    }

    if (!cfg.autoStudy) return;

    // 切节后等待 4.5 秒让新 cards iframe 与播放器完整加载
    if (Date.now() - studyState.chapterSwitchAt < 4500) return;

    // 人脸弹窗优先级最高：弹窗未消失前不抢操作，等待人脸自动过检
    if (isFaceModalActive()) return;

    if (tasks.length === 0) {
      const mainDoc = getMainCardsDoc();
      if (!mainDoc) return;
      if (!studyState.emptyWaitSince) {
        studyState.emptyWaitSince = Date.now();
        return;
      }
      if (Date.now() - studyState.emptyWaitSince > 4500) {
        if (!trySwitchNextCardTab() && cfg.autoNextChapter) {
          goToNextChapter(cfg.skipFinishedChapters);
        }
      }
      return;
    }

    studyState.emptyWaitSince = 0;

    if (!targetTask) {
      // 本卡片全部视频任务点已标 ans-job-finished
      if (!trySwitchNextCardTab() && cfg.autoNextChapter) {
        goToNextChapter(cfg.skipFinishedChapters);
      }
      return;
    }

    // 若非目标视频正在播放，暂停掉避免多开冲突
    for (const t of tasks) {
      if (t.idx !== targetTask.idx && t.videoEl && !t.videoEl.paused) {
        try {
          t.videoEl.pause();
        } catch (e) {}
      }
    }

    // 若目标视频已播完 (ended=true) 但 .ans-job-finished 稍有延迟，最多等待 4 秒自动推进下一视频
    if (targetTask.videoEl && targetTask.videoEl.ended) {
      if (!studyState.videoEndedAt) {
        studyState.videoEndedAt = Date.now();
        return;
      }
      if (Date.now() - studyState.videoEndedAt > 4000) {
        studyState.videoEndedAt = 0;
        const nextUnfinished = tasks.find((t) => t.idx > targetTask.idx && !t.finished);
        if (nextUnfinished) {
          studyState.manualVideoIndex = nextUnfinished.idx;
          startTaskPlayback(nextUnfinished, tasks.length);
        } else if (!trySwitchNextCardTab() && cfg.autoNextChapter) {
          goToNextChapter(cfg.skipFinishedChapters);
        }
      }
      return;
    }

    studyState.videoEndedAt = 0;
    startTaskPlayback(targetTask, tasks.length);
  }

  // ================= 图片压缩与载入 =================
  function compressAndSaveFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.onload = () => {
        const rawImg = new Image();
        rawImg.onerror = () => reject(new Error('图片格式无法解析'));
        rawImg.onload = () => {
          const maxSide = 960;
          let w = rawImg.naturalWidth;
          let h = rawImg.naturalHeight;
          if (w > maxSide || h > maxSide) {
            const ratio = Math.min(maxSide / w, maxSide / h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const cctx = c.getContext('2d');
          cctx.fillStyle = '#ffffff';
          cctx.fillRect(0, 0, w, h);
          cctx.drawImage(rawImg, 0, 0, w, h);
          const outDataUrl = c.toDataURL('image/jpeg', 0.92);
          photoDataUrl = outDataUrl;
          consecutiveFails = 0;
          writeStore(STORE_IMG_KEY, outDataUrl);
          reloadPhotoElement(outDataUrl).then(() => resolve(outDataUrl));
        };
        rawImg.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // ================= 悬浮控制面板（人脸过检 + 自选章节 + 多视频连播） =================
  let logLines = [];
  let logEl = null;
  let statusBadgeEl = null;
  let studyProgressEl = null;
  let previewImgEl = null;
  let chapterSelectEl = null;
  let studyToggleBtn = null;
  let lastCatalogHash = '';

  function appendLog(msg) {
    const t = new Date().toTimeString().slice(0, 8);
    logLines.push(`[${t}] ${msg}`);
    if (logLines.length > 50) logLines.shift();
    if (logEl) {
      logEl.textContent = logLines.join('\n');
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  function updateStatusText(txt, color) {
    if (!statusBadgeEl) return;
    statusBadgeEl.textContent = txt;
    statusBadgeEl.style.color = color || '#059669';
  }

  function updateStudyProgressText(txt, color) {
    if (!studyProgressEl) return;
    studyProgressEl.textContent = txt;
    studyProgressEl.style.color = color || '#18181b';
  }

  function refreshStudyControlsUI() {
    if (!studyToggleBtn) return;
    studyToggleBtn.textContent = cfg.autoStudy ? '暂停连刷' : '开始连刷';
    studyToggleBtn.classList.toggle('is-running', !!cfg.autoStudy);
  }

  function refreshChapterDropdownUI(chapters) {
    if (!chapterSelectEl) return;
    const list = chapters || getCatalogChapters();
    if (!list.length) return;
    const hash = list.map((c) => `${c.id}:${c.active ? 1 : 0}:${c.unfinishCount}:${c.finished ? 1 : 0}`).join('|');
    if (hash === lastCatalogHash) return;
    lastCatalogHash = hash;

    const prevSelected = chapterSelectEl.value;
    chapterSelectEl.innerHTML = '';
    for (const c of list) {
      const opt = document.createElement('option');
      opt.value = c.id;
      const badge = c.finished ? '[已完成]' : c.unfinishCount > 0 ? `[剩${c.unfinishCount}]` : '[未完成]';
      opt.textContent = `${c.title} ${badge}`;
      if (c.active) opt.selected = true;
      chapterSelectEl.appendChild(opt);
    }
    if (!list.some((c) => c.active) && prevSelected) {
      const hasPrev = list.some((c) => c.id === prevSelected);
      if (hasPrev) chapterSelectEl.value = prevSelected;
    }
  }

  function shouldShowPanel() {
    if (isTopWin) return true;
    return !!document.querySelector(
      '.faceCollectStart, .faceCollectStartVideo, #videos-container, #videos-container-video'
    );
  }

  function mountPanel() {
    if (!document.body || document.getElementById('cx-face-auto-panel')) return;
    if (!shouldShowPanel()) return;

    if (!document.getElementById('cx-face-auto-css')) {
      const styleEl = document.createElement('style');
      styleEl.id = 'cx-face-auto-css';
      styleEl.textContent = `
        #cx-face-auto-panel {
          position: fixed; left: 20px; bottom: 20px; z-index: 2147483646; width: 340px;
          background: rgba(255, 255, 255, 0.97);
          backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
          color: #141413; border: 1px solid #e6e4dd; border-radius: 14px;
          box-shadow: 0 14px 36px -6px rgba(20, 20, 19, 0.12), 0 2px 6px rgba(20, 20, 19, 0.04);
          font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
          user-select: none; overflow: hidden;
        }
        #cx-face-auto-panel * { box-sizing: border-box; }
        #cx-face-hdr {
          display: flex; align-items: center; justify-content: space-between;
          padding: 10px 13px; cursor: move; background: #faf9f5;
          border-bottom: 1px solid #eeece6;
        }
        .cx-brand { display: flex; align-items: center; gap: 7px; min-width: 0; }
        .cx-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: #d97757; }
        .cx-title { font-weight: 600; font-size: 12.5px; color: #141413; letter-spacing: -0.01em; }
        .cx-ver {
          font-size: 10px; font-weight: 600; color: #78756e;
          background: #f2f0e9; border: 1px solid #e6e4dd;
          padding: 0 5px; border-radius: 5px; line-height: 16px;
        }
        .cx-hdr-actions { display: flex; align-items: center; gap: 6px; }
        .cx-coffee-btn {
          display: inline-flex; align-items: center; gap: 5px;
          border: 1px solid #e5bea9; background: #fdf3ed; color: #a94b2b;
          font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 8px;
          cursor: pointer; transition: all .15s ease;
        }
        .cx-coffee-btn:hover { background: #fae6da; border-color: #d97757; color: #8f3c20; }
        .cx-coffee-btn.is-open { background: #d97757; border-color: #d97757; color: #ffffff; }
        #cx-face-fold {
          border: 1px solid #e6e4dd; background: #ffffff; color: #5e5d59;
          border-radius: 7px; padding: 3px 8px; font-size: 11px; font-weight: 500;
          cursor: pointer; transition: all .15s ease;
        }
        #cx-face-fold:hover { background: #f5f4ef; color: #141413; }
        #cx-face-body { padding: 11px 13px 12px; display: flex; flex-direction: column; gap: 10px; }
        .cx-sec { padding-bottom: 10px; border-bottom: 1px solid #f0eee8; }
        .cx-face-top { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; }
        .cx-avatar-box {
          width: 42px; height: 42px; border-radius: 9px; overflow: hidden; flex-shrink: 0;
          background: #f5f4ef; border: 1px solid #e6e4dd;
          display: flex; align-items: center; justify-content: center;
        }
        .cx-upload-btn {
          display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 6px;
          cursor: pointer; background: #ffffff; border: 1px solid #d9d6ce;
          color: #141413; font-size: 11px; font-weight: 600; transition: all .15s ease;
        }
        .cx-upload-btn:hover { background: #faf9f5; border-color: #b8b5ad; }
        .cx-chips { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
        .cx-chip {
          display: inline-flex; align-items: center; gap: 4px; cursor: pointer;
          padding: 2px 6.5px; border-radius: 6px; font-size: 11px; font-weight: 500;
          background: #f5f4ef; border: 1px solid #e6e4dd; color: #5e5d59;
          transition: all .14s ease; white-space: nowrap;
        }
        .cx-chip input[type="checkbox"] {
          appearance: none; -webkit-appearance: none; width: 11px; height: 11px; margin: 0;
          border-radius: 3px; border: 1.5px solid #b0ada5; background: #fff;
          position: relative; cursor: pointer; flex-shrink: 0;
        }
        .cx-chip input[type="checkbox"]:checked {
          background: #d97757; border-color: #d97757;
        }
        .cx-chip input[type="checkbox"]:checked::after {
          content: ""; position: absolute; left: 2.5px; top: 0.5px; width: 3.5px; height: 6px;
          border: solid #fff; border-width: 0 1.5px 1.5px 0; transform: rotate(42deg);
        }
        .cx-chip:has(input:checked) {
          background: #ffffff; border-color: #d9d6ce; color: #141413; font-weight: 600;
        }
        .cx-select {
          background: #ffffff; color: #141413; border: 1px solid #d9d6ce;
          border-radius: 7px; font-size: 11px; padding: 4px 6px; outline: none;
        }
        .cx-select:focus { border-color: #d97757; }
        .cx-row-gap { display: flex; gap: 6px; margin-bottom: 8px; }
        .cx-btn-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; margin-bottom: 8px; }
        .cx-btn {
          padding: 5px 4px; border: 1px solid #e6e4dd; border-radius: 7px;
          background: #f5f4ef; color: #141413; cursor: pointer;
          font-size: 11px; font-weight: 600; text-align: center; transition: all .14s ease;
        }
        .cx-btn:hover { background: #ebe9e1; }
        .cx-btn-dark {
          background: #141413; border-color: #141413; color: #ffffff; padding: 4px 10px; white-space: nowrap;
        }
        .cx-btn-dark:hover { background: #2c2c2a; }
        .cx-btn-toggle { background: #d97757; border-color: #d97757; color: #ffffff; }
        .cx-btn-toggle:hover { background: #c66647; }
        .cx-btn-toggle.is-running { background: #ffffff; border-color: #141413; color: #141413; }
        .cx-btn-toggle.is-running:hover { background: #faf9f5; }
        .cx-log-head {
          display: flex; align-items: center; justify-content: space-between;
          font-size: 11px; color: #78756e; margin-bottom: 4px;
        }
        #cx-face-log {
          margin: 0; padding: 7px 9px; height: 64px; overflow-y: auto;
          background: #faf9f5; border: 1px solid #eeece6; border-radius: 8px;
          color: #5e5d59; font: 10.5px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace;
          white-space: pre-wrap; word-break: break-all;
        }
        #cx-face-log::-webkit-scrollbar { width: 4px; }
        #cx-face-log::-webkit-scrollbar-thumb { background: #d9d6ce; border-radius: 4px; }
        #cx-donate-modal {
          display: none; padding: 14px 12px; border-radius: 11px;
          background: #faf9f5; border: 1px solid #e6e4dd; text-align: center;
        }
        .cx-qr-wrap {
          width: 248px; height: 248px; margin: 10px auto 12px; border-radius: 12px;
          background: #ffffff; border: 1px solid #e6e4dd; padding: 8px;
          box-shadow: 0 4px 14px rgba(20, 20, 19, 0.06);
          display: flex; align-items: center; justify-content: center; overflow: hidden;
        }
        .cx-qr-empty { color: #78756e; font-size: 11px; line-height: 1.5; padding: 8px; }
      `;
      (document.head || document.documentElement).appendChild(styleEl);
    }

    const showStudyUI = isTopWin && (isStudyPage || isCourseHome);
    const wrap = document.createElement('div');
    wrap.id = 'cx-face-auto-panel';

    wrap.innerHTML = `
      <div id="cx-face-hdr">
        <div class="cx-brand">
          <span class="cx-dot"></span>
          <span class="cx-title">学习通助手</span>
          <span class="cx-ver">v2.5.1</span>
        </div>
        <div class="cx-hdr-actions">
          <button id="cx-donate-btn" class="cx-coffee-btn" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>
            <span>请喝咖啡</span>
          </button>
          <button id="cx-face-fold" type="button">收起</button>
        </div>
      </div>

      <div id="cx-face-body">
        <div id="cx-donate-modal">
          <div style="font-weight:600;font-size:13.5px;color:#141413;">请作者喝杯续命咖啡</div>
          <div style="font-size:11.5px;color:#78756e;margin-top:4px;line-height:1.5;">完全免费开源，省下来的时间安心复习。<br/>如果觉得好用，欢迎扫码自愿投喂一杯冰美式</div>
          <div class="cx-qr-wrap">
            <img id="cx-donate-qr" style="width:100%;height:100%;object-fit:contain;display:block;" alt="微信赞赏码" />
          </div>
          <div style="display:flex;gap:8px;justify-content:center;">
            <a href="https://github.com/chanhaiguanwu/chaoxing-face-auto" target="_blank" rel="noopener" style="text-decoration:none;padding:5px 13px;border-radius:7px;background:#141413;color:#fff;font-size:11.5px;font-weight:600;">GitHub 点 Star</a>
            <button type="button" id="cx-donate-close" class="cx-btn" style="padding:5px 13px;font-size:11.5px;">返回控制面板</button>
          </div>
        </div>

        <div id="cx-main-sections" style="display:flex;flex-direction:column;gap:10px;">
        <div class="cx-sec">
          <div class="cx-face-top">
            <div class="cx-avatar-box">
              <img id="cx-face-preview" style="width:100%;height:100%;object-fit:cover;display:none;" />
              <span id="cx-face-empty" style="font-size:10px;color:#a1a1aa;text-align:center;">未选</span>
            </div>
            <div style="flex:1;min-width:0;">
              <div id="cx-face-status" style="font-weight:600;font-size:12px;margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>
              <div style="display:flex;gap:6px;align-items:center;">
                <label class="cx-upload-btn">
                  更换照片
                  <input id="cx-face-file" type="file" accept="image/*" style="display:none;" />
                </label>
                <select id="cx-face-fitmode" class="cx-select" style="padding:3px 6px;">
                  <option value="auto" ${cfg.fitMode === 'auto' ? 'selected' : ''}>智能构图</option>
                  <option value="contain" ${cfg.fitMode === 'contain' ? 'selected' : ''}>完整留边</option>
                  <option value="cover" ${cfg.fitMode === 'cover' ? 'selected' : ''}>铺满裁剪</option>
                </select>
              </div>
            </div>
          </div>

          <div class="cx-chips">
            <label class="cx-chip"><input type="checkbox" id="cx-face-en" ${cfg.enabled ? 'checked' : ''} /><span>虚拟摄像头</span></label>
            <label class="cx-chip"><input type="checkbox" id="cx-face-auto" ${cfg.autoClick ? 'checked' : ''} /><span>自动过人脸</span></label>
            <label class="cx-chip"><input type="checkbox" id="cx-face-motion" ${cfg.microMotion ? 'checked' : ''} /><span>微动态</span></label>
          </div>
        </div>

        ${
          showStudyUI
            ? `
        <div class="cx-sec">
          <div id="cx-study-progress" style="font-size:11.5px;font-weight:600;color:#18181b;margin-bottom:7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">正在读取课程章节与任务点...</div>

          <div class="cx-row-gap">
            <select id="cx-chapter-select" class="cx-select" style="flex:1;min-width:0;">
              <option value="">加载章节目录中...</option>
            </select>
            <button id="cx-chapter-jump" class="cx-btn cx-btn-dark" type="button">跳转</button>
          </div>

          <div class="cx-btn-grid">
            <button id="cx-study-toggle" class="cx-btn cx-btn-toggle" type="button"></button>
            <button id="cx-play-cur" class="cx-btn" type="button">播当前</button>
            <button id="cx-next-video" class="cx-btn" type="button">下个视频</button>
            <button id="cx-next-chap" class="cx-btn" type="button">下一节</button>
          </div>

          <div class="cx-chips" style="flex-wrap:nowrap;">
            <select id="cx-study-rate" class="cx-select" style="padding:2px 4px;">
              <option value="1" ${Number(cfg.playbackRate) === 1 ? 'selected' : ''}>1x</option>
              <option value="1.25" ${Number(cfg.playbackRate) === 1.25 ? 'selected' : ''}>1.25x</option>
              <option value="1.5" ${Number(cfg.playbackRate) === 1.5 ? 'selected' : ''}>1.5x</option>
              <option value="2" ${Number(cfg.playbackRate) === 2 ? 'selected' : ''}>2x</option>
            </select>
            <label class="cx-chip"><input type="checkbox" id="cx-study-mute" ${cfg.muteVideo ? 'checked' : ''} /><span>静音</span></label>
            <label class="cx-chip"><input type="checkbox" id="cx-study-skip" ${cfg.skipFinishedChapters ? 'checked' : ''} /><span>跳已完</span></label>
            <label class="cx-chip"><input type="checkbox" id="cx-study-autonext" ${cfg.autoNextChapter ? 'checked' : ''} /><span>下节</span></label>
            <label class="cx-chip"><input type="checkbox" id="cx-study-antipause" ${cfg.antiPause ? 'checked' : ''} /><span>防暂停</span></label>
          </div>
        </div>
        `
            : ''
        }

        <div>
          <div class="cx-log-head">
            <span>运行记录</span>
          </div>
          <pre id="cx-face-log"></pre>
        </div>
        </div>
      </div>
    `;

    document.body.appendChild(wrap);

    // 赞赏咖啡弹窗逻辑（内嵌高清 Base64 赞赏码，0 网络请求、0 毫秒秒开）
    const donateModal = wrap.querySelector('#cx-donate-modal');
    const mainSections = wrap.querySelector('#cx-main-sections');
    const donateBtn = wrap.querySelector('#cx-donate-btn');
    const donateClose = wrap.querySelector('#cx-donate-close');
    const donateQr = wrap.querySelector('#cx-donate-qr');
    const WECHAT_QR_DATA_URL = 'data:image/webp;base64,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';
    donateQr.src = WECHAT_QR_DATA_URL;

    function toggleDonateView(forceOpen) {
      if (bodyEl.style.display === 'none') {
        bodyEl.style.display = 'flex';
        foldBtn.textContent = '收起';
      }
      const willOpen = typeof forceOpen === 'boolean' ? forceOpen : donateModal.style.display !== 'block';
      donateModal.style.display = willOpen ? 'block' : 'none';
      mainSections.style.display = willOpen ? 'none' : 'flex';
      donateBtn.classList.toggle('is-open', willOpen);
    }

    donateBtn.addEventListener('click', () => toggleDonateView());
    donateClose.addEventListener('click', () => toggleDonateView(false));

    statusBadgeEl = wrap.querySelector('#cx-face-status');
    previewImgEl = wrap.querySelector('#cx-face-preview');
    const emptyTipEl = wrap.querySelector('#cx-face-empty');
    logEl = wrap.querySelector('#cx-face-log');
    studyProgressEl = wrap.querySelector('#cx-study-progress');
    chapterSelectEl = wrap.querySelector('#cx-chapter-select');
    studyToggleBtn = wrap.querySelector('#cx-study-toggle');

    function refreshPreviewUI() {
      if (photoDataUrl) {
        previewImgEl.src = photoDataUrl;
        previewImgEl.style.display = 'block';
        emptyTipEl.style.display = 'none';
        updateStatusText(cfg.enabled ? '人脸已就绪 · 自动值守中' : '已暂停接管摄像头', cfg.enabled ? '#059669' : '#b45309');
      } else {
        previewImgEl.style.display = 'none';
        emptyTipEl.style.display = 'block';
        updateStatusText('请先选择本人正脸照片', '#b45309');
      }
    }

    refreshPreviewUI();
    refreshStudyControlsUI();
    refreshChapterDropdownUI();
    appendLog(photoDataUrl ? '已载入照片与刷课调度器' : '等待选择本人正脸照片...');

    wrap.querySelector('#cx-face-file').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        await compressAndSaveFile(f);
        refreshPreviewUI();
        appendLog(`照片已保存 (${f.name})，自动识别已就绪`);
        tickFaceAutomation();
      } catch (err) {
        appendLog('照片载入失败: ' + err.message);
      }
    });

    wrap.querySelector('#cx-face-en').addEventListener('change', (e) => {
      cfg.enabled = e.target.checked;
      saveCfg();
      refreshPreviewUI();
    });

    wrap.querySelector('#cx-face-auto').addEventListener('change', (e) => {
      cfg.autoClick = e.target.checked;
      saveCfg();
    });

    wrap.querySelector('#cx-face-motion').addEventListener('change', (e) => {
      cfg.microMotion = e.target.checked;
      saveCfg();
    });

    wrap.querySelector('#cx-face-fitmode').addEventListener('change', (e) => {
      cfg.fitMode = e.target.value;
      saveCfg();
    });

    if (showStudyUI) {
      wrap.querySelector('#cx-chapter-jump').addEventListener('click', () => {
        const cid = chapterSelectEl ? chapterSelectEl.value : '';
        if (cid) {
          cfg.autoStudy = true;
          saveCfg();
          refreshStudyControlsUI();
          jumpToChapterById(cid, '手动选章跳转');
        }
      });

      studyToggleBtn.addEventListener('click', () => {
        cfg.autoStudy = !cfg.autoStudy;
        saveCfg();
        refreshStudyControlsUI();
        appendLog(cfg.autoStudy ? '已开启自动连刷（多视频顺序播放 + 自动下一节）' : '已暂停自动连刷');
        if (cfg.autoStudy) tickStudyAutomation();
      });

      wrap.querySelector('#cx-play-cur').addEventListener('click', () => {
        if (isCourseHome) {
          const list = getCatalogChapters();
          const target = list.find((c) => !c.finished) || list[0];
          if (target) jumpToChapterById(target.id, '进入章节学习');
          return;
        }
        const tasks = collectVideoTasks();
        const target =
          (studyState.manualVideoIndex !== null && tasks[studyState.manualVideoIndex]) ||
          tasks.find((t) => !t.finished) ||
          tasks[0];
        if (target) {
          startTaskPlayback(target, tasks.length);
        } else {
          appendLog('当前页面未检测到可播放的视频任务点');
        }
      });

      wrap.querySelector('#cx-next-video').addEventListener('click', () => {
        const tasks = collectVideoTasks();
        if (!tasks.length) {
          appendLog('本页暂无视频任务点');
          return;
        }
        const curIdx =
          studyState.manualVideoIndex !== null
            ? studyState.manualVideoIndex
            : Math.max(0, tasks.findIndex((t) => !t.finished));
        for (const t of tasks) {
          if (t.videoEl && !t.videoEl.paused) {
            try {
              t.videoEl.pause();
            } catch (e) {}
          }
        }
        let nextTask = tasks.find((t) => t.idx > curIdx && !t.finished);
        if (!nextTask) nextTask = tasks[(curIdx + 1) % tasks.length];
        studyState.manualVideoIndex = nextTask.idx;
        studyState.videoEndedAt = 0;
        appendLog(`手动切换播放第 ${nextTask.idx + 1}/${tasks.length} 个视频`);
        startTaskPlayback(nextTask, tasks.length);
      });

      wrap.querySelector('#cx-next-chap').addEventListener('click', () => {
        goToNextChapter(cfg.skipFinishedChapters);
      });

      wrap.querySelector('#cx-study-rate').addEventListener('change', (e) => {
        cfg.playbackRate = parseFloat(e.target.value) || 2;
        saveCfg();
        appendLog(`播放倍速已设置为 ${cfg.playbackRate}x`);
        const tasks = collectVideoTasks();
        tasks.forEach((t) => {
          if (t.videoEl && !t.videoEl.paused) applyPlaybackRate(t, cfg.playbackRate);
        });
      });

      wrap.querySelector('#cx-study-mute').addEventListener('change', (e) => {
        cfg.muteVideo = e.target.checked;
        saveCfg();
        const tasks = collectVideoTasks();
        tasks.forEach((t) => {
          if (t.videoEl) t.videoEl.muted = cfg.muteVideo;
        });
      });

      wrap.querySelector('#cx-study-skip').addEventListener('change', (e) => {
        cfg.skipFinishedChapters = e.target.checked;
        saveCfg();
      });

      wrap.querySelector('#cx-study-autonext').addEventListener('change', (e) => {
        cfg.autoNextChapter = e.target.checked;
        saveCfg();
      });

      wrap.querySelector('#cx-study-antipause').addEventListener('change', (e) => {
        cfg.antiPause = e.target.checked;
        saveCfg();
        appendLog(cfg.antiPause ? '已开启防鼠标移出/切屏暂停' : '已关闭防移出暂停');
      });
    }

    const bodyEl = wrap.querySelector('#cx-face-body');
    const foldBtn = wrap.querySelector('#cx-face-fold');
    foldBtn.addEventListener('click', () => {
      const hidden = bodyEl.style.display === 'none';
      bodyEl.style.display = hidden ? 'flex' : 'none';
      foldBtn.textContent = hidden ? '收起' : '展开';
    });

    const hdr = wrap.querySelector('#cx-face-hdr');
    let dragging = false, startX = 0, startY = 0, origLeft = 20, origBottom = 20;
    hdr.addEventListener('mousedown', (e) => {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = wrap.getBoundingClientRect();
      origLeft = rect.left;
      origBottom = pageWin.innerHeight - rect.bottom;
      e.preventDefault();
    });
    const onDragMove = (e) => {
      if (!dragging) return;
      const nx = Math.max(0, Math.min(pageWin.innerWidth - 120, origLeft + (e.clientX - startX)));
      const nb = Math.max(0, Math.min(pageWin.innerHeight - 40, origBottom - (e.clientY - startY)));
      wrap.style.left = nx + 'px';
      wrap.style.bottom = nb + 'px';
    };
    const onDragEnd = () => {
      dragging = false;
    };
    pageWin.addEventListener('mousemove', onDragMove);
    pageWin.addEventListener('mouseup', onDragEnd);
    antiPauseCleanupList.push(() => {
      pageWin.removeEventListener('mousemove', onDragMove);
      pageWin.removeEventListener('mouseup', onDragEnd);
    });
  }

  let faceLoopId = null;
  let studyLoopId = null;
  let tokenLoopId = null;

  pageWin.__CX_FACE_AUTO_CLEANUP__ = function () {
    if (faceLoopId !== null) {
      pageWin.clearInterval(faceLoopId);
      faceLoopId = null;
    }
    if (studyLoopId !== null) {
      pageWin.clearInterval(studyLoopId);
      studyLoopId = null;
    }
    if (tokenLoopId !== null) {
      pageWin.clearInterval(tokenLoopId);
      tokenLoopId = null;
    }
    for (const tid of activeTimers) {
      pageWin.clearInterval(tid);
    }
    activeTimers.clear();
    for (const fn of antiPauseCleanupList) {
      try {
        fn();
      } catch (e) {}
    }
    antiPauseCleanupList.length = 0;
    const oldStyle = document.getElementById('cx-face-auto-css');
    if (oldStyle) oldStyle.remove();
    const old = document.getElementById('cx-face-auto-panel');
    if (old) old.remove();
  };

  function startLoops() {
    mountPanel();
    faceLoopId = pageWin.setInterval(() => {
      mountPanel();
      tickFaceAutomation();
    }, 900);

    // 每 8 分钟后台静默预续期上传签名，彻底防止长视频播放超 20 分钟后签名失效
    tokenLoopId = pageWin.setInterval(() => {
      refreshUploadToken(false);
    }, 8 * 60 * 1000);

    if (isTopWin && (isStudyPage || isCourseHome)) {
      studyLoopId = pageWin.setInterval(() => {
        refreshChapterDropdownUI();
        tickStudyAutomation();
      }, 1800);
      pageWin.setTimeout(() => {
        refreshChapterDropdownUI();
        tickStudyAutomation();
      }, 800);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startLoops, { once: true });
  } else {
    startLoops();
  }
})();
