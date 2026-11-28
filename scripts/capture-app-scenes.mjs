#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const websiteRoot = path.resolve(__dirname, '..');
const frontendRoot = path.resolve(websiteRoot, '..', 'frontend');
const publicScreenshotsDir = path.join(websiteRoot, 'public', 'screenshots');
const sceneAssetsDir = path.join(__dirname, 'scene-assets');
const rawExportDir = process.env.EXPORT_SCENES_DIR || '/tmp/theaver_raw_scenes';
const miniAppRendersDir =
  process.env.EXPORT_MINIAPP_RENDERS_DIR || path.join(rawExportDir, '_miniapp');

const SCENES = {
  'hero-desktop': { width: 1200, height: 750 },
  'hero-pane-chats': { width: 320, height: 750 },
  'hero-pane-dialog': { width: 441, height: 750 },
  'hero-pane-inspector': { width: 439, height: 750 },
  'chats-mobile': { width: 390, height: 780 },
  'calls-stream': { width: 880, height: 550 },
  'bots-miniapp': { width: 880, height: 550 },
  'theme-glass': { width: 880, height: 550 },
  'theme-classic': { width: 880, height: 550 },
};

const HERO_PANE_SLICES = [
  { name: 'hero-pane-chats', left: 0, top: 0, width: 640, height: 1500 },
  { name: 'hero-pane-dialog', left: 640, top: 0, width: 882, height: 1500 },
  { name: 'hero-pane-inspector', left: 1522, top: 0, width: 878, height: 1500 },
];

const ROOT_COMPAT_SCENES = ['hero-desktop', 'chats-mobile', 'calls-stream'];
const LOCALES = ['en', 'ru'];
const THEMES = ['light', 'dark'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result || {});
        }
      }
    });
  }

  async open() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`CDP evaluation failed: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

async function startAssetsHttpServer(rootDir) {
  const resolvedRoot = path.resolve(rootDir);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = (req.url || '/').split('?')[0];
      const safeRel = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(resolvedRoot, safeRel === path.sep ? 'index.html' : safeRel);
      if (!filePath.startsWith(resolvedRoot)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const stat = await fs.stat(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { server, port: address.port };
}

async function launchHeadlessChromium() {
  const chromiumBin = process.env.CHROMIUM_BIN || '/usr/bin/chromium';
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'theaver_miniapp_cdp_'));
  const proc = spawn(
    chromiumBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  const wsBrowserUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chromium CDP endpoint. stderr:\n${stderr}`));
    }, 15000);

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exited early with code ${code}. stderr:\n${stderr}`));
    });
  });

  const cdpBaseHttp = wsBrowserUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
  const listRes = await fetch(`${cdpBaseHttp}/json/list`);
  const targets = await listRes.json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Could not find Chromium page CDP target');
  }

  const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  return {
    cdp,
    async dispose() {
      cdp.close();
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((resolve) => proc.once('exit', resolve));
        proc.kill('SIGTERM');
        await Promise.race([
          exited,
          sleep(1000).then(() => {
            if (proc.exitCode === null) proc.kill('SIGKILL');
          }),
        ]);
      }
      await fs
        .rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
        .catch(() => {});
    },
  };
}

async function captureMiniAppViewports() {
  await fs.mkdir(miniAppRendersDir, { recursive: true });
  const { server, port } = await startAssetsHttpServer(sceneAssetsDir);
  let browser;
  try {
    browser = await launchHeadlessChromium();
    const { cdp } = browser;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 499,
      height: 550,
      deviceScaleFactor: 2,
      mobile: false,
    });

    for (const locale of LOCALES) {
      for (const theme of THEMES) {
        const targetUrl = `http://127.0.0.1:${port}/miniapp/hangout-poll.html?locale=${locale}&theme=${theme}`;
        await cdp.send('Page.navigate', { url: targetUrl });

        let ready = false;
        for (let attempt = 0; attempt < 60; attempt++) {
          await sleep(100);
          ready = await cdp.evaluate(`(async () => {
            if (document.readyState !== 'complete') return false;
            if (document.fonts && document.fonts.ready) {
              await document.fonts.ready;
            }
            const imgs = Array.from(document.images);
            return imgs.every((img) => img.complete && img.naturalWidth > 0);
          })()`);
          if (ready) break;
        }
        if (!ready) {
          throw new Error(`Mini App fixture failed to settle images for ${locale}-${theme}`);
        }
        await sleep(120);

        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const outPath = path.join(miniAppRendersDir, `${locale}-${theme}@2x.png`);
        await fs.writeFile(outPath, Buffer.from(data, 'base64'));
        await assertEncodedFile(outPath, 998, 1100);
      }
    }
  } finally {
    if (browser) {
      await browser.dispose();
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

async function sliceHeroPanesIfNeeded({ force = false } = {}) {
  for (const locale of LOCALES) {
    for (const theme of THEMES) {
      const heroPath = path.join(rawExportDir, locale, `hero-desktop-${theme}@2x.png`);
      let heroStat;
      try {
        heroStat = await fs.stat(heroPath);
      } catch {
        continue;
      }

      for (const slice of HERO_PANE_SLICES) {
        const panePath = path.join(rawExportDir, locale, `${slice.name}-${theme}@2x.png`);
        let needsSlice = force;
        if (!needsSlice) {
          try {
            const paneStat = await fs.stat(panePath);
            if (paneStat.mtimeMs < heroStat.mtimeMs) {
              needsSlice = true;
            }
          } catch {
            needsSlice = true;
          }
        }
        if (needsSlice) {
          await sharp(heroPath)
            .extract({
              left: slice.left,
              top: slice.top,
              width: slice.width,
              height: slice.height,
            })
            .png()
            .toFile(panePath);
        }
      }
    }
  }
}

async function assertEncodedFile(filePath, expectedWidth, expectedHeight, minBytes = 1024) {
  const stat = await fs.stat(filePath);
  if (stat.size <= minBytes) {
    throw new Error(`Encoded file too small (${stat.size} bytes): ${filePath}`);
  }
  const meta = await sharp(filePath).metadata();
  if (meta.width !== expectedWidth || meta.height !== expectedHeight) {
    throw new Error(
      `Dimension mismatch for ${filePath}: got ${meta.width}x${meta.height}, expected ${expectedWidth}x${expectedHeight}`,
    );
  }
}

async function exportResizerAssets() {
  const resizerDir = path.join(publicScreenshotsDir, 'resizer-assets');
  await fs.mkdir(resizerDir, { recursive: true });

  const specs = [
    ['avatars/artem.png', 'artem.webp', 96, 96, 86],
    ['avatars/kira.png', 'kira.webp', 96, 96, 86],
    ['avatars/group-weekend.png', 'group-weekend.webp', 96, 96, 86],
    ['avatars/bot-pulse.png', 'bot-pulse.webp', 96, 96, 86],
    ['avatars/sofa.png', 'sofa.webp', 96, 96, 86],
    ['avatars/channel-vinyl.png', 'channel-vinyl.webp', 96, 96, 86],
    ['avatars/maksim.png', 'maksim.webp', 96, 96, 86],
    ['avatars/lena.png', 'lena.webp', 96, 96, 86],
    ['avatars/danil.png', 'danil.webp', 96, 96, 86],
    ['avatars/kira.png', 'kira-lg.webp', 200, 200, 88],
    ['media/chat-rooftop-sunset.png', 'rooftop-sunset.webp', 640, 427, 86],
    ['media/profile-media-2.png', 'profile-media-2.webp', 240, 240, 84],
    ['media/profile-media-3.png', 'profile-media-3.webp', 240, 240, 84],
  ];

  for (const [srcRel, dstName, width, height, quality] of specs) {
    const srcPath = path.join(sceneAssetsDir, srcRel);
    const dstPath = path.join(resizerDir, dstName);
    await sharp(srcPath)
      .resize(width, height, { fit: 'cover', kernel: sharp.kernel.lanczos3 })
      .webp({ quality })
      .toFile(dstPath);
    await assertEncodedFile(dstPath, width, height, 512);
  }

  const wallpaperSpecs = [
    {
      srcRel: path.join('wallpapers', 'science', 'science_1.svg'),
      dstName: 'wallpaper-light.webp',
      bgHex: '#DCEAF6',
      doodleHex: '#0088CC',
      doodleOpacity: '0.14',
    },
    {
      srcRel: path.join('wallpapers', 'space', 'space_1.svg'),
      dstName: 'wallpaper-dark.webp',
      bgHex: '#141922',
      doodleHex: '#5CB8E6',
      doodleOpacity: '0.12',
    },
  ];

  const rawGroupMarker =
    '<g fill="#000000" fill-opacity="1" stroke="#000000" stroke-opacity="1" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">';

  for (const wp of wallpaperSpecs) {
    const svgPath = path.join(frontendRoot, 'assets', wp.srcRel);
    const rawSvg = await fs.readFile(svgPath, 'utf8');
    if (!rawSvg.includes(rawGroupMarker)) {
      throw new Error(`Unexpected SVG wrapper structure in ${svgPath}`);
    }
    const tintedSvg = rawSvg.replace(
      rawGroupMarker,
      `<rect width="1024" height="1024" fill="${wp.bgHex}" />\n  <g fill="${wp.doodleHex}" fill-opacity="${wp.doodleOpacity}" stroke="${wp.doodleHex}" stroke-opacity="${wp.doodleOpacity}" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">`,
    );
    const dstPath = path.join(resizerDir, wp.dstName);
    await sharp(Buffer.from(tintedSvg, 'utf8'))
      .resize(720, 720, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
      .webp({ quality: 88 })
      .toFile(dstPath);
    await assertEncodedFile(dstPath, 720, 720, 1024);
  }

  console.log(
    `[OK] Exported and verified ${specs.length} fluid pane-resizer assets + ${wallpaperSpecs.length} seamless wallpaper tiles.`,
  );
}

async function main() {
  const skipFlutter = process.argv.includes('--skip-flutter');

  if (!skipFlutter) {
    console.log(`Rendering Mini App Chromium viewports into ${miniAppRendersDir}...`);
    await captureMiniAppViewports();

    console.log(`Rendering real production @2x scenes from Flutter into ${rawExportDir}...`);
    const res = spawnSync(
      'flutter',
      ['test', '--no-pub', 'test/tools/export_marketing_scenes_test.dart'],
      {
        cwd: frontendRoot,
        stdio: 'inherit',
        env: {
          ...process.env,
          EXPORT_SCENES_DIR: rawExportDir,
          EXPORT_SCENE_ASSETS_DIR: sceneAssetsDir,
          EXPORT_MINIAPP_RENDERS_DIR: miniAppRendersDir,
          EXPORT_GLASS_MODE: process.env.EXPORT_GLASS_MODE || 'full',
        },
      },
    );
    if (res.status !== 0) {
      throw new Error(`Flutter scene export failed with exit code ${res.status}`);
    }
  }

  await sliceHeroPanesIfNeeded({ force: !skipFlutter });
  await exportResizerAssets();

  let validatedCount = 0;

  for (const locale of LOCALES) {
    const outDir = path.join(publicScreenshotsDir, locale);
    await fs.mkdir(outDir, { recursive: true });

    for (const theme of THEMES) {
      for (const [sceneName, dims] of Object.entries(SCENES)) {
        const srcPng = path.join(rawExportDir, locale, `${sceneName}-${theme}@2x.png`);
        const baseName = `${sceneName}-${theme}`;

        const out2xWebp = path.join(outDir, `${baseName}@2x.webp`);
        const out2xAvif = path.join(outDir, `${baseName}@2x.avif`);
        const out1xWebp = path.join(outDir, `${baseName}.webp`);
        const out1xAvif = path.join(outDir, `${baseName}.avif`);

        await sharp(srcPng).webp({ quality: 88 }).toFile(out2xWebp);
        await sharp(srcPng).avif({ quality: 65, effort: 4 }).toFile(out2xAvif);

        await sharp(srcPng)
          .resize(dims.width, dims.height, {
            fit: 'fill',
            kernel: sharp.kernel.lanczos3,
          })
          .webp({ quality: 88 })
          .toFile(out1xWebp);

        await sharp(srcPng)
          .resize(dims.width, dims.height, {
            fit: 'fill',
            kernel: sharp.kernel.lanczos3,
          })
          .avif({ quality: 68, effort: 4 })
          .toFile(out1xAvif);

        await assertEncodedFile(out2xWebp, dims.width * 2, dims.height * 2);
        await assertEncodedFile(out2xAvif, dims.width * 2, dims.height * 2);
        await assertEncodedFile(out1xWebp, dims.width, dims.height);
        await assertEncodedFile(out1xAvif, dims.width, dims.height);
        validatedCount += 4;

        if (locale === 'en' && ROOT_COMPAT_SCENES.includes(sceneName)) {
          for (const [src, suffix, w, h] of [
            [out2xWebp, '@2x.webp', dims.width * 2, dims.height * 2],
            [out2xAvif, '@2x.avif', dims.width * 2, dims.height * 2],
            [out1xWebp, '.webp', dims.width, dims.height],
            [out1xAvif, '.avif', dims.width, dims.height],
          ]) {
            const compatPath = path.join(publicScreenshotsDir, `${baseName}${suffix}`);
            await fs.copyFile(src, compatPath);
            await assertEncodedFile(compatPath, w, h);
            validatedCount += 1;
          }
        }
      }
    }
  }

  console.log(
    `[OK] Generated and verified ${validatedCount} screenshot assets (144 localized + 24 root compat).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
