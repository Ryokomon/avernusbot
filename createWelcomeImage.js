import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Register your font (Cinzel-Bold.ttf) and give it an internal name
GlobalFonts.registerFromPath(
  path.join(__dirname, 'assets', 'Cinzel-Bold.ttf'),
  'AvernusCinzel'
);

const BG_PATH = path.join(__dirname, 'assets', 'avernus-welcome-image.png');

let cachedBg = null;

async function getBackground() {
  if (!cachedBg) {
    cachedBg = await loadImage(BG_PATH);
  }
  return cachedBg;
}

/**
 * @param {import('discord.js').GuildMember} member
 * @returns {Promise<Buffer>}
 */
export async function createWelcomeImage(member) {
  const bg = await getBackground();
  const width = bg.width;
  const height = bg.height;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  // Draw background
  ctx.drawImage(bg, 0, 0, width, height);

  // --- TEXT SETTINGS ---
  const displayName = member.displayName || member.user.username;

  // Adjust this to taste
  const FONT_SIZE = 60;
  const FONT_COLOR = '#ff9600';

  ctx.font = `${FONT_SIZE}px "AvernusCinzel"`;
  ctx.fillStyle = FONT_COLOR;
  ctx.textBaseline = 'middle';

  // Left-aligned placement (you measured these)
  const TEXT_X = 72;
  const TEXT_Y = 918;

  // Slight shadow for readability
  ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = 2;
  ctx.shadowOffsetY = 2;

  ctx.fillText(displayName, TEXT_X, TEXT_Y);

  return canvas.toBuffer('image/png');
}