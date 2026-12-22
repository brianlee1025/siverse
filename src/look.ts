import { Color, SRGBColorSpace } from "three";
import type { Assistant } from "../shared/types";
import type { Surface } from "./scene/pbr";

// The office is dressed for the assistant it's connected to. Claude: a warm brick building with oak and cream.
// Codex: a graphite building with polished concrete, pale ash and slate, and teal light. The models are written once,
// in Claude's colours; `tone` turns those into Codex's as a model is built.

let current: Assistant = "claude";
/** Set by OfficeScene before anything in it draws; the scene's contents start afresh when it changes. */
export function setLook(assistant: Assistant) {
  current = assistant;
}
export const currentLook = () => current;
/** One value for each look. */
export const pick = <T,>(claude: T, codex: T): T => (current === "codex" ? codex : claude);

const hsl = { h: 0, s: 0, l: 0 };
const color = new Color();
const from = (h: number, s: number, l: number) => `#${color.setHSL(h, s, Math.min(1, l), SRGBColorSpace).getHexString()}`;
/** Cream, sand and tan, the colours that make the first look warm. */
const isWarm = () => hsl.h > 0.02 && hsl.h < 0.2;
const COOL = 0.58; // a blue-grey

/** A light or backdrop colour for the current look: warm ones turn cool, as bright as before. */
export function air(value: string): string {
  if (current === "claude") return value;
  color.set(value).getHSL(hsl, SRGBColorSpace);
  return isWarm() || hsl.h > 0.7 ? from(COOL, hsl.s * 0.4, hsl.l) : value; // pinks too
}

const own = new Set<string>();
/** A team's colour: it stays the same in both looks. */
export function keep(value: string): string {
  own.add(value);
  return value;
}

const known = new Map<string, [Surface, string]>();
/** What a part is made of in the current look. */
export function tone(surface: Surface, value: string): [Surface, string] {
  if (current === "claude" || own.has(value)) return [surface, value];
  const key = `${surface}|${value}`;
  let made = known.get(key);
  if (!made) known.set(key, (made = codex(surface, value)));
  return made;
}

function codex(surface: Surface, value: string): [Surface, string] {
  color.set(value).getHSL(hsl, SRGBColorSpace);
  switch (surface) {
    case "planks":
      return ["screed", "#ccd3d8"]; // the floor
    case "brick":
      return ["concrete", "#4d565f"]; // the building
    case "wood": // light timber is pale ash, dark timber is slate
      return hsl.l > 0.5 ? [surface, from(0.1, 0.3, hsl.l + 0.12)] : ["paint", from(COOL, 0.13, hsl.l * 0.62)];
    case "leather":
      return isWarm() || hsl.h < 0.03 ? [surface, "#23857a"] : [surface, value];
    case "paint":
    case "plaster":
    case "stone":
    case "concrete":
    case "fabric":
    case "carpet":
      return isWarm() ? [surface, from(COOL, Math.min(0.14, hsl.s * 0.4), hsl.l)] : [surface, value];
    case "metal": // brass is brushed nickel
      return isWarm() && hsl.s > 0.2 ? [surface, from(COOL, 0.06, hsl.l + 0.1)] : [surface, value];
    default:
      return [surface, value];
  }
}
