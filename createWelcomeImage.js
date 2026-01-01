import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WELCOME_IMAGE_CONFIGS = [
  {
    backgroundFile: 'avernus-welcome-image.png',
    fontFile: 'Cinzel-Bold.ttf',
    fontFamily: 'AvernusCinzel',
    fontSize: 60,
    fontColor: '#ff9600',
    textX: 72,
    textY: 920,
  },
  {
    // TODO: Replace these placeholders with your own image + font.
    backgroundFile: 'welcome-image-2.png',
    fontFile: 'REPLACE_WITH_FONT_FILE.ttf',
    fontFamily: 'ReplaceWithFontFamilyTwo',
    fontSize: 58,
    fontColor: '#ffffff',
    textX: 84,
    textY: 910,
  },
  {
    // TODO: Replace these placeholders with your own image + font.
    backgroundFile: 'welcome-image-3.png',
    fontFile: 'REPLACE_WITH_FONT_FILE.ttf',
    fontFamily: 'ReplaceWithFontFamilyThree',
    fontSize: 64,
    fontColor: '#f9b233',
    textX: 90,
    textY: 900,
  },
];

const registeredFonts = new Set();
for (const config of WELCOME_IMAGE_CONFIGS) {
  if (!registeredFonts.has(config.fontFamily)) {
    const fontPath = path.join(__dirname, 'assets', config.fontFile);
    if (fs.existsSync(fontPath)) {
      GlobalFonts.registerFromPath(fontPath, config.fontFamily);
      registeredFonts.add(config.fontFamily);
    }
  }
}

const backgroundCache = new Map();

async function getBackground(backgroundPath) {
  if (!backgroundCache.has(backgroundPath)) {
    backgroundCache.set(backgroundPath, await loadImage(backgroundPath));
  }
  return backgroundCache.get(backgroundPath);
}

/**
 * @param {import('discord.js').GuildMember} member
 * @returns {Promise<Buffer>}
 */
export async function createWelcomeImage(member) {
  const config =
    WELCOME_IMAGE_CONFIGS[
      Math.floor(Math.random() * WELCOME_IMAGE_CONFIGS.length)
    ];
  const backgroundPath = path.join(__dirname, 'assets', config.backgroundFile);
  const bg = await getBackground(backgroundPath);
  const width = bg.width;
  const height = bg.height;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // Draw background
  ctx.drawImage(bg, 0, 0, width, height);

  // --- TEXT SETTINGS ---
  const displayName = member.displayName || member.user.username;

  // Adjust this to taste
  const fontFamily = registeredFonts.has(config.fontFamily)
    ? config.fontFamily
    : 'sans-serif';
  ctx.font = `${config.fontSize}px "${fontFamily}"`;
  ctx.fillStyle = config.fontColor;
  ctx.textBaseline = 'middle';

  // Slight shadow for readability
  ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = 2;
  ctx.shadowOffsetY = 2;

  ctx.fillText(displayName, config.textX, config.textY);

  return canvas.toBuffer('image/png');

}
