// ==UserScript==
// @name         学习通全能刷课 · 照片过人脸 + 自选章节 + 多视频连播助手
// @namespace    cx-virtual-face-auto
// @version      2.5.0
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
        Object.defineProperty(docObj, 'hidden', { get: () => !cfg.antiPause && false, configurable: true });
        Object.defineProperty(docObj, 'visibilityState', { get: () => 'visible', configurable: true });
        docObj.hasFocus = () => true;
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

  // ================= 照片加载与背景融合处理 =================
  let photoDataUrl = readStore(STORE_IMG_KEY, '');
  let loadedImage = null;
  let detectedBgColor = '#f4f6f9';
  let featheredCanvas = null;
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
      featheredCanvas = null;
    } catch (e) {
      detectedBgColor = '#ffffff';
      featheredCanvas = null;
    }
  }

  function reloadPhotoElement(dataUrl) {
    return new Promise((resolve) => {
      if (!dataUrl) {
        loadedImage = null;
        featheredCanvas = null;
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
        featheredCanvas = null;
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
        const srcDrawable = featheredCanvas || loadedImage;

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

    // 同步底部进度文本
    const chapTitle = activeChapter ? activeChapter.title : '当前小节';
    if (tasks.length === 0) {
      updateStudyProgressText(`${chapTitle} · 本卡无视频或加载中`, '#94a3b8');
    } else if (targetTask) {
      const v = targetTask.videoEl;
      const pct =
        v && v.duration && v.duration > 0
          ? ` ${Math.min(100, Math.round((v.currentTime / v.duration) * 100))}%`
          : '';
      updateStudyProgressText(
        `${chapTitle} · 视频 ${finishedCount}/${tasks.length} 完成 (第${targetTask.idx + 1}个${pct})`,
        '#38bdf8'
      );
    } else {
      updateStudyProgressText(`${chapTitle} · 本节 ${tasks.length} 个视频全部完成`, '#10b981');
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
        .cx-hdr-actions { display: flex; align-items: center; gap: 5px; }
        .cx-coffee-btn {
          border: 1px solid #efd5c8; background: #fdf5f1; color: #b85838;
          font-size: 11px; font-weight: 600; padding: 3px 8px; border-radius: 7px;
          cursor: pointer; transition: background .15s ease;
        }
        .cx-coffee-btn:hover { background: #fbe9e0; }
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
          display: none; padding: 12px; border-radius: 10px;
          background: #faf9f5; border: 1px solid #e6e4dd; text-align: center;
        }
        .cx-qr-wrap {
          width: 152px; height: 152px; margin: 9px auto; border-radius: 10px;
          background: #ffffff; border: 1px solid #e6e4dd; padding: 6px;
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
          <span class="cx-ver">v2.5</span>
        </div>
        <div class="cx-hdr-actions">
          <button id="cx-donate-btn" class="cx-coffee-btn" type="button">请喝咖啡</button>
          <button id="cx-face-fold" type="button">收起</button>
        </div>
      </div>

      <div id="cx-face-body">
        <div id="cx-donate-modal">
          <div style="font-weight:600;font-size:12.5px;color:#09090b;">请作者喝杯续命咖啡</div>
          <div style="font-size:11px;color:#71717a;margin-top:3px;line-height:1.45;">完全免费开源，省下来的时间好好复习。<br/>如果觉得好用，欢迎自愿投喂一杯冰美式</div>
          <div class="cx-qr-wrap">
            <img id="cx-donate-qr" style="width:100%;height:100%;object-fit:contain;display:none;" alt="微信赞赏码" />
            <div id="cx-donate-placeholder" class="cx-qr-empty">
              赞赏码加载中...<br/>去 GitHub 点个 Star 也是支持
            </div>
          </div>
          <div style="display:flex;gap:6px;justify-content:center;">
            <a href="https://github.com/chanhaiguanwu/chaoxing-face-auto" target="_blank" rel="noopener" style="text-decoration:none;padding:4px 10px;border-radius:6px;background:#18181b;color:#fff;font-size:11px;font-weight:600;">GitHub 点 Star</a>
            <button type="button" id="cx-donate-close" class="cx-btn" style="padding:4px 10px;">返回</button>
          </div>
        </div>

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
    `;

    document.body.appendChild(wrap);

    // 赞赏咖啡弹窗逻辑（加载仓库 donate-wechat.png 微信赞赏码）
    const donateModal = wrap.querySelector('#cx-donate-modal');
    const donateBtn = wrap.querySelector('#cx-donate-btn');
    const donateClose = wrap.querySelector('#cx-donate-close');
    const donateQr = wrap.querySelector('#cx-donate-qr');
    const donatePh = wrap.querySelector('#cx-donate-placeholder');
    const WECHAT_QR_URL = 'https://raw.githubusercontent.com/chanhaiguanwu/chaoxing-face-auto/main/donate-wechat.png';

    function showDonateQr() {
      donateQr.style.display = 'none';
      donatePh.style.display = 'block';
      donateQr.onload = () => {
        donatePh.style.display = 'none';
        donateQr.style.display = 'block';
      };
      donateQr.onerror = () => {
        donateQr.style.display = 'none';
        donatePh.textContent = '赞赏码加载失败，去 GitHub 点个 Star 也是支持';
        donatePh.style.display = 'block';
      };
      donateQr.src = WECHAT_QR_URL;
    }

    donateBtn.addEventListener('click', () => {
      const isOpen = donateModal.style.display === 'block';
      donateModal.style.display = isOpen ? 'none' : 'block';
      if (!isOpen) showDonateQr();
    });
    donateClose.addEventListener('click', () => {
      donateModal.style.display = 'none';
    });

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
        updateStatusText(cfg.enabled ? '人脸已就绪 · 自动值守中' : '已暂停接管摄像头', cfg.enabled ? '#10b981' : '#f59e0b');
      } else {
        previewImgEl.style.display = 'none';
        emptyTipEl.style.display = 'block';
        updateStatusText('请先选择本人正脸照片', '#f59e0b');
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
      bodyEl.style.display = hidden ? 'block' : 'none';
      foldBtn.textContent = hidden ? '收起' : '展开';
    });

    const hdr = wrap.querySelector('#cx-face-hdr');
    let dragging = false, startX = 0, startY = 0, origLeft = 16, origBottom = 16;
    hdr.addEventListener('mousedown', (e) => {
      if (e.target === foldBtn) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = wrap.getBoundingClientRect();
      origLeft = rect.left;
      origBottom = pageWin.innerHeight - rect.bottom;
      e.preventDefault();
    });
    pageWin.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const nx = Math.max(0, Math.min(pageWin.innerWidth - 120, origLeft + (e.clientX - startX)));
      const nb = Math.max(0, Math.min(pageWin.innerHeight - 40, origBottom - (e.clientY - startY)));
      wrap.style.left = nx + 'px';
      wrap.style.bottom = nb + 'px';
    });
    pageWin.addEventListener('mouseup', () => {
      dragging = false;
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
