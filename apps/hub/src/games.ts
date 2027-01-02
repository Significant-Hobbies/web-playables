export interface GameMeta {
  id: string;
  title: string;
  tagline: string;
  genre: string;
  status: "live" | "soon";
  engine?: "godot";
  entry?: string;
}

export const GAMES: GameMeta[] = [
  {
    id: "ember-road",
    title: "Ember Road",
    tagline: "Choose an oath and forge gear that survives the next defeat.",
    genre: "Idle RPG",
    status: "live",
    entry: "games/ember-road/entry.md",
  },
  {
    id: "war-chest",
    title: "War Chest",
    tagline: "Pack your chest and hold the gate while families escape.",
    genre: "Turn-based tactics",
    status: "live",
    engine: "godot",
  },
  {
    id: "idle-startup",
    title: "Idle Startup",
    tagline: "Hire your first team and ship before the runway runs out.",
    genre: "Business simulator",
    status: "live",
  },
];
