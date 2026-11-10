// 확장 아이콘 PNG를 만든다. 이미지 라이브러리 없이 Chromium으로 SVG를 찍는다.
// 그림은 말풍선 안의 "아"다. 이름 amolla의 첫 글자이고, 16px에서도 읽히는지 확인하고 골랐다.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION_DIR, findChromium } from '../test/e2e/harness.mjs';

const out = join(EXTENSION_DIR, 'icons');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: findChromium(), channel: 'chromium' });
const page = await browser.newPage();
await page.setViewportSize({ width: 600, height: 400 }); // 아주 작은 뷰포트는 헤드리스에서 깨져 찍힌다
for (const size of [16, 32, 48, 128]) {
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">
    <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">
      <path d="M30 8 H98 A24 24 0 0 1 122 32 V76 A24 24 0 0 1 98 100 H60 L36 122 V100 H30 A24 24 0 0 1 6 76 V32 A24 24 0 0 1 30 8 Z" fill="#1f6b50"/>
      <text x="64" y="56" text-anchor="middle" dominant-baseline="central" font-family="'Apple SD Gothic Neo','Noto Sans KR',sans-serif" font-weight="800" font-size="70" fill="#ffffff">아</text>
    </svg></body></html>`);
  await page.locator('svg').screenshot({ path: join(out, `${size}.png`), omitBackground: true });
  console.log(`icons/${size}.png`);
}
await browser.close();
