/*
 * Actions: one click that rolls several named rolls together, like an attack and its damage. They show as one roll card
 * and post as one Discord message, with the stat's description under the results. A stat with `together` on rolls this
 * way. No screen, so the browser and the server (a player's roll from their sheet) roll actions the same way.
 */
import { isSingleD20, type RollMode } from "./rolls.ts";
import { rollWithMode, type ModeRoll } from "./encyclopedia/roll-mode.ts";
import { addBonus } from "./roll-dialog.ts";

export const DESCRIPTION_MAX = 2000, MAX_PARTS = 6;
export type ActionPartAsk = { name: string; formula: string };
export type Outcome = { ok: boolean; text: string };
export type ActionPart = { name: string; formula: string; total: number; detail: string; mode?: "high" | "low"; outcome?: Outcome };

/** Which part Advantage and Disadvantage apply to: the first one that is a single d20 (the attack). -1 when none is. */
export const modePart = (parts: ActionPartAsk[]) => parts.findIndex(p => isSingleD20(p.formula));

/** Which part a situational bonus goes on unless the roller picks another: the d20 part, else the first. */
export const bonusPart = (parts: ActionPartAsk[]) => Math.max(0, modePart(parts));

/** The parts with the dialog's bonus added to one of them. Throws addBonus's message when the bonus can't be added. */
export function withPartBonus<P extends ActionPartAsk>(parts: P[], bonus: string, to: number): P[] {
  return parts.map((p, i) => i === to ? { ...p, formula: addBonus(p.formula, bonus) } : p);
}

/**
 * Rolls every part. Advantage or Disadvantage applies to the d20 part only (the attack, not its damage); an action with
 * no d20 part rolls each part normally. `outcomes` works out Success or Fail for a part from its total, when it has a target.
 */
export function rollParts(parts: ActionPartAsk[], mode: RollMode | undefined, random: () => number = Math.random, outcomes?: (i: number, total: number) => Outcome | null | undefined): { parts: ActionPart[]; rolled: ModeRoll[] } {
  const at = modePart(parts);
  const rolled = parts.map((p, i) => rollWithMode(p.formula, i === at ? mode : "normal", random));
  return {
    rolled,
    parts: parts.map((p, i) => {
      const r = rolled[i], outcome = outcomes?.(i, r.total) ?? undefined;
      return { name: p.name, formula: r.formula, total: r.total, detail: r.detail, ...(r.mode ? { mode: r.mode } : {}), ...(outcome ? { outcome } : {}) };
    }),
  };
}

/** "Attack 25 · Damage 11": an action in one line, for the roll log's Earlier list and plain-text posts. */
export const partsSummary = (parts: Pick<ActionPart, "name" | "total">[]) => parts.map(p => `${p.name} ${p.total}`).join(" · ");

/** A description as it is shown and posted: line breaks kept (at most one blank line), trimmed, at most 2,000 characters. */
export const cleanDescription = (text: string | undefined) =>
  (text ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, DESCRIPTION_MAX);
