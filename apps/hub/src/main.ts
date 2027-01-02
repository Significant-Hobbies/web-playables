import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/jetbrains-mono";
import "./style.css";

for (const card of document.querySelectorAll<HTMLAnchorElement>("a[data-game]")) {
  const id = card.dataset.game;
  if (!id) continue;
  card.addEventListener("click", (event) => {
    const health = (
      window as Window & {
        appHealth?: {
          track: (name: string, properties?: { game_id: string }) => void;
          flush?: () => Promise<unknown>;
        };
      }
    ).appHealth;
    health?.track("game_opened", { game_id: id });
    if (
      !health ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    let navigated = false;
    const navigate = () => {
      if (navigated) return;
      navigated = true;
      window.location.assign(card.href);
    };
    window.setTimeout(navigate, 800);
    Promise.resolve(health.flush?.())
      .catch(() => {})
      .finally(navigate);
  });
}

const app = document.getElementById("app");
if (!app) throw new Error("#app missing");

const repositoryUrl = "https://github.com/Significant-Hobbies/web-playables";
const footer = document.createElement("studio-footer");
footer.setAttribute("product", "Web Playables");
footer.setAttribute("url", "https://idle.aliveville.com");
footer.setAttribute("catalog-id", "web-playables");
footer.setAttribute("capture", "newsletter");
footer.setAttribute("variant", "studio");
footer.setAttribute("art-mode", "scene");
footer.setAttribute("wordmark", "poster");
footer.setAttribute("data-mode", "dark");

const footerConfig = document.createElement("script");
footerConfig.type = "application/json";
footerConfig.textContent = JSON.stringify({
  summary: "A browser-game lab with Ember Road, Idle Startup and War Chest.",
  groups: [
    {
      title: "project",
      links: [
        { label: "GitHub repository", href: repositoryUrl },
        { label: "idle startup", href: "/play/idle-startup/" },
        { label: "war chest", href: "/play/war-chest/" },
        { label: "ember road", href: "/play/ember-road/" },
      ],
    },
  ],
  art: {
    src: "/footer-art/web-playables.webp",
    alt: "Web Playables: A browser-game packaging workshop centers an original miniature level and save capsule. Distinct playable-world props sit in open frames beside an offline travel case and modest packaging tools.",
  },
});
footer.append(footerConfig);
app.replaceChildren(footer);

document.addEventListener("click", (event) => {
  const githubLink = event
    .composedPath()
    .find((target) => target instanceof HTMLAnchorElement && target.href === repositoryUrl);
  if (!githubLink) return;
  const health = (
    window as Window & {
      appHealth?: {
        track: (name: string, properties?: { game_id: string }) => void;
        flush?: () => Promise<unknown>;
      };
    }
  ).appHealth;
  health?.track("source_repository_opened");
  void Promise.resolve(health?.flush?.()).catch(() => {});
});
