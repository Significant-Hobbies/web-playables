import { defineConfig } from "vite";
import { GAMES } from "./src/games";
import { PUBLIC_COPY } from "./src/public-copy";

const origin = "https://idle.aliveville.com";
const live = GAMES.filter((game) => game.status === "live");

export default defineConfig({
  base: "./",
  plugins: [
    {
      name: "arcade-catalog",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          const schema = {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            name: PUBLIC_COPY.status,
            description: PUBLIC_COPY.intro,
            url: `${origin}/`,
            hasPart: live.map((game) => ({
              "@type": "VideoGame",
              name: game.title,
              description: game.tagline,
              url: `${origin}/play/${game.id}/`,
              image: `${origin}/art/${game.id}.webp`,
              gamePlatform: "Web browser",
              isAccessibleForFree: true,
            })),
          };
          return html
            .replace(
              "<!-- catalog-schema -->",
              `<script type="application/ld+json">${JSON.stringify(schema)}</script>`,
            )
            .replaceAll("ARCADE_SUMMARY", PUBLIC_COPY.intro)
            .replace(
              "<!-- game-list -->",
              live
                .map(
                  (game) => `
            <a class="game-card game-card--live" href="/play/${game.id}/" data-game="${game.id}" aria-label="Play ${game.title}">
              <img class="game-card__cover" src="/art/${game.id}.webp" alt="" />
              <div class="game-card__body">
                <span class="genre">${game.genre}</span>
                <h2>${game.title}</h2><p>${game.tagline}</p>
                <span class="game-card__play">Play now <span aria-hidden="true">→</span></span>
              </div>
            </a>`,
                )
                .join(""),
            );
        },
      },
    },
  ],
});
