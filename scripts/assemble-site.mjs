import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { GAMES } from "../apps/hub/src/games.ts";

const root = process.cwd();
const gamesDir = path.join(root, "games");
const hubDist = path.join(root, "apps", "hub", "dist");
const hubCover = path.join(root, "apps", "hub", "src", "assets", "arcade.jpg");

if (!existsSync(hubDist)) {
  console.error("Hub build not found at apps/hub/dist. Build the hub before assembling the site.");
  process.exit(1);
}

// Save support must update with the game even when a browser cached the prior host.
const cloudHostVersion = createHash("sha256")
  .update(readFileSync(path.join(hubDist, "cloud-host.js")))
  .digest("hex")
  .slice(0, 16);
const cloudHostScript = `/cloud-host.js?v=${cloudHostVersion}`;

cpSync(hubCover, path.join(hubDist, "og-card.jpg"));

// Only the hosted pages get discovery metadata. The Playables zips are self-contained.
function discovery(html, id) {
  const game = GAMES.find((entry) => entry.id === id);
  if (!game) throw new Error(`No arcade listing for ${id}`);
  const url = `https://idle.aliveville.com/play/${id}/`;
  const image = `https://idle.aliveville.com/art/${id}.webp`;
  const schema = {
    "@context": "https://schema.org",
    "@type": "VideoGame",
    name: game.title,
    url,
    image,
    genre: game.genre,
    description: game.tagline,
    gamePlatform: "Web browser",
    isAccessibleForFree: true,
    isPartOf: { "@type": "CollectionPage", url: "https://idle.aliveville.com/" },
  };
  const fields = {
    "og:title": game.title,
    "og:description": game.tagline,
    "og:type": "website",
    "og:url": url,
    "og:image": image,
  };
  const tags = Object.entries(fields)
    .filter(([key]) => !html.includes(`property="${key}"`))
    .map(([key, value]) => `<meta property="${key}" content="${value}" />`)
    .join("\n");
  return html.replace(
    "</head>",
    `${tags}
    <meta name="twitter:card" content="summary_large_image" />
    <script type="application/ld+json">${JSON.stringify(schema)}</script>
    <script src="${cloudHostScript}"></script></head>`,
  );
}

const playDir = path.join(hubDist, "play");
mkdirSync(playDir, { recursive: true });

let copied = 0;
for (const entry of readdirSync(gamesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;

  const source = path.join(gamesDir, entry.name, "dist", "web");
  if (!existsSync(source)) continue;

  const destination = path.join(playDir, entry.name);
  cpSync(source, destination, { recursive: true });
  const htmlFile = path.join(destination, "index.html");
  const html = readFileSync(htmlFile, "utf8");
  const description = html.match(/name="description"\s+content="([^"]+)"/)?.[1] || entry.name;
  writeFileSync(
    htmlFile,
    discovery(
      html.replace(
        "</head>",
        `<meta name="ai-summary" content="${description}" /><link rel="alternate" type="text/markdown" href="https://idle.aliveville.com/play/${entry.name}.md" /></head>`,
      ),
      entry.name,
    ),
  );
  copied += 1;
  console.log(`Copied games/${entry.name}/dist/web to apps/hub/dist/play/${entry.name}/`);
}

console.log(`Assembled site with ${copied} game${copied === 1 ? "" : "s"}.`);

const warChest = path.join(root, "engine-games/war-chest/dist/web");
if (!existsSync(path.join(warChest, "index.html"))) {
  throw new Error(
    "War Chest web export is missing. Run pnpm war-chest:build before assembling the full site.",
  );
}
cpSync(warChest, path.join(playDir, "war-chest"), { recursive: true });
cpSync(
  path.join(root, "engine-games/war-chest/assets/banner-steel/lantern-gate.png"),
  path.join(hubDist, "war-chest-cover.png"),
);
console.log("Copied War Chest web export to apps/hub/dist/play/war-chest/");

const warHtmlPath = path.join(playDir, "war-chest", "index.html");
writeFileSync(warHtmlPath, discovery(readFileSync(warHtmlPath, "utf8"), "war-chest"));
