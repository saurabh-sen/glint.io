// Glint's icons, from one drawing: the four-point glint (the site's and the radial's mark) on the notch's ink.
// Run: node packages/design/brand/make-icons.mjs  (uses the sharp that Next.js already installs)
// Writes the master SVGs next to this file, the website's favicon / PWA / Apple icons, and a 1024 px PNG that
// `pnpm --filter @glint/desktop tauri icon` turns into the Mac app's icon set.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
// sharp comes with Next.js (it optimises images), so load it from where Next resolves it.
const fromWeb = createRequire(join(root, "apps/web/package.json"));
const sharp = createRequire(fromWeb.resolve("next/package.json"))("sharp");

const CYAN = "#24c8db";
const YELLOW = "#ffd97a";

/** The glint: a four-point star with curved sides, centred on (cx, cy), `r` from centre to tip. */
const star = (cx, cy, r, k = 0.13) => {
  const a = r * k; // how far the curves pull towards the centre: smaller = thinner arms
  return `M${cx} ${cy - r} C${cx + a} ${cy - a} ${cx + a} ${cy - a} ${cx + r} ${cy} C${cx + a} ${cy + a} ${cx + a} ${cy + a} ${cx} ${cy + r} C${cx - a} ${cy + a} ${cx - a} ${cy + a} ${cx - r} ${cy} C${cx - a} ${cy - a} ${cx - a} ${cy - a} ${cx} ${cy - r}Z`;
};

/**
 * One icon on a `size` canvas. `inset`: margin around the tile (macOS draws app icons on an 824 px tile inside 1024);
 * `radius`: tile corner radius as a share of the tile; `scale`: star size as a share of the tile.
 */
function svg({ size = 1024, inset = 0, radius = 0.225, scale = 0.36, shadow = false, square = false }) {
  const tile = size - inset * 2;
  const c = size / 2;
  const r = tile * scale;
  const rr = square ? 0 : tile * radius;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="#17262d"/>
      <stop offset="1" stop-color="#05090b"/>
    </linearGradient>
    <radialGradient id="halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="${CYAN}" stop-opacity="0.55"/>
      <stop offset="0.55" stop-color="${CYAN}" stop-opacity="0.12"/>
      <stop offset="1" stop-color="${CYAN}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glint" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.28" stop-color="#fff6dc"/>
      <stop offset="0.55" stop-color="${YELLOW}"/>
      <stop offset="1" stop-color="${CYAN}"/>
    </radialGradient>
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${tile * 0.025}"/></filter>
    <filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="${tile * 0.02}" stdDeviation="${tile * 0.025}" flood-color="#000" flood-opacity="0.45"/></filter>
  </defs>
  <rect x="${inset}" y="${inset}" width="${tile}" height="${tile}" rx="${rr}" fill="url(#bg)"${shadow ? ' filter="url(#drop)"' : ""}/>
  <rect x="${inset + 1.5}" y="${inset + 1.5}" width="${tile - 3}" height="${tile - 3}" rx="${Math.max(rr - 1.5, 0)}" fill="none" stroke="#ffffff" stroke-opacity="0.09" stroke-width="3"/>
  <circle cx="${c}" cy="${c}" r="${r * 1.25}" fill="url(#halo)"/>
  <path d="${star(c, c, r)}" fill="${CYAN}" opacity="0.7" filter="url(#soft)"/>
  <path d="${star(c, c, r)}" fill="url(#glint)"/>
  <path d="${star(c + r * 0.78, c - r * 0.78, r * 0.2, 0.16)}" fill="${YELLOW}"/>
</svg>`;
}

const png = (s, size, out) => sharp(Buffer.from(s)).resize(size, size).png({ compressionLevel: 9 }).toFile(out);

/** A .ico holding PNG images (fine for every current browser). */
async function ico(s, sizes, out) {
  const images = await Promise.all(sizes.map((n) => sharp(Buffer.from(s)).resize(n, n).png().toBuffer()));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((img, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], e);
    header.writeUInt8(sizes[i] >= 256 ? 0 : sizes[i], e + 1);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(img.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += img.length;
  });
  writeFileSync(out, Buffer.concat([header, ...images]));
}

const web = join(root, "apps/web");
mkdirSync(join(web, "public/icons"), { recursive: true });

const tile = svg({}); // full-bleed rounded tile: favicons, Apple, PWA
const mac = svg({ inset: 100, radius: 0.225, shadow: true }); // macOS app icon grid: 824 px tile inside 1024
const maskable = svg({ square: true, scale: 0.27 }); // PWA maskable: full bleed, star inside the 80% safe zone
const small = svg({ size: 64, scale: 0.42 }); // favicons: a bigger star so it reads at 16 px

writeFileSync(join(here, "glint-icon.svg"), tile);
writeFileSync(join(here, "glint-app-icon.svg"), mac);
writeFileSync(join(web, "src/app/icon.svg"), small);
await ico(small, [16, 32, 48], join(web, "src/app/favicon.ico"));
await png(tile, 180, join(web, "src/app/apple-icon.png"));
await png(tile, 192, join(web, "public/icons/icon-192.png"));
await png(tile, 512, join(web, "public/icons/icon-512.png"));
await png(maskable, 512, join(web, "public/icons/maskable-512.png"));
await png(mac, 1024, join(here, "glint-app-icon-1024.png"));
// Menu-bar icon: a black glint on transparent, drawn as a macOS template image (macOS recolours it for light and
// dark menu bars). 18 pt glyph in a 22 pt square, saved at 2x.
const tray = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><path d="${star(21, 23, 17, 0.14)}" fill="#000"/><path d="${star(36, 8, 5, 0.16)}" fill="#000"/></svg>`;
await png(tray, 44, join(root, "apps/desktop/src-tauri/icons/tray-template.png"));
console.log("icons written");
