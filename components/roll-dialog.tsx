"use client";
import { useEffect, useRef, useState } from "react";
import { Dices, Plus, X } from "lucide-react";
import { BONUS_MAX, NOTE_MAX, addBonus, asksBeforeRolls, cleanBonus, modeNames, plainChoice, setAsksBeforeRolls, setRollDialogHost, watchShift, type RollAsk, type RollChoice } from "@/lib/roll-dialog";
import { DESCRIPTION_MAX, cleanDescription, modePart, withPartBonus } from "@/lib/roll-action";
import { ownDice3D, setOwnDice3D } from "@/lib/dice-throw";
import { isSingleD20, withKeepMode, type RollMode } from "@/lib/rolls";
import "./roll-dialog.css";

type Open = { ask: RollAsk; resolve: (c: RollChoice | null) => void; id: number };
const quick = ["+1d4", "+1d6", "+1", "+2", "-1", "-1d4"];
let sequence = 0;

/**
 * The roll dialog (lib/roll-dialog.ts), mounted once on every page: a situational bonus, Advantage / Normal /
 * Disadvantage, a note that goes on the roll's label (roll log, Discord, Roll20), and the roll's description. An action
 * (several rolls made together, like Attack and Damage) lists each part. Enter rolls; Escape cancels.
 */
export default function RollDialogHost() {
  const [open, setOpen] = useState<Open | null>(null);
  useEffect(() => { watchShift(); }, []);
  useEffect(() => setRollDialogHost(p => setOpen(old => { old?.resolve(null); return { ...p, id: ++sequence }; })), []);
  if (!open) return null;
  const close = (c: RollChoice | null) => { open.resolve(c); setOpen(o => o?.id === open.id ? null : o); };
  return <RollDialog key={open.id} ask={open.ask} onDone={close} />;
}

function RollDialog({ ask, onDone }: { ask: RollAsk; onDone: (c: RollChoice | null) => void }) {
  const box = useRef<HTMLDialogElement>(null), bonusInput = useRef<HTMLInputElement>(null);
  const parts = ask.parts && ask.parts.length > 1 ? ask.parts : null, at = parts ? modePart(parts) : -1;
  const start = plainChoice(ask), names = parts ? (at >= 0 ? modeNames(parts[at].formula) : null) : modeNames(ask.formula, ask.twice);
  const [bonus, setBonus] = useState(""), [mode, setMode] = useState<RollMode>(names ? start.mode : "normal"), [note, setNote] = useState(start.note);
  const [bonusTo, setBonusTo] = useState(start.bonusTo ?? 0);
  const [description, setDescription] = useState(ask.description ?? ""), [describing, setDescribing] = useState(!!ask.description?.trim());
  const [threeD, setThreeD] = useState(ownDice3D), [asks, setAsks] = useState(asksBeforeRolls);
  useEffect(() => { const d = box.current; if (d && !d.open) { try { d.showModal(); } catch { d.setAttribute("open", ""); } } bonusInput.current?.focus(); }, []);
  let base = ask.formula, error = "", rows: { name: string; formula: string }[] = [];
  try {
    if (parts) rows = withPartBonus(parts, bonus, bonusTo).map((p, i) => ({ name: p.name, formula: i === at && mode !== "normal" ? withKeepMode(p.formula, mode) : p.formula }));
    else base = addBonus(ask.formula, bonus);
  } catch (e) { error = e instanceof Error ? e.message : "That bonus can’t be added."; if (parts) rows = parts; }
  const d20 = isSingleD20(ask.formula), shown = names && mode !== "normal" && d20 ? withKeepMode(base, mode) : base;
  const twiceNote = !parts && names && mode !== "normal" && !d20 ? `rolled twice, ${names[mode].toLowerCase()}` : "";
  const fixed = !!ask.fixedDescription, kept = cleanDescription(description);
  const go = () => { if (error) return; onDone({ bonus: cleanBonus(bonus), mode, note: note.trim().slice(0, NOTE_MAX), ...(kept && (describing || fixed) ? { description: kept } : {}), ...(parts ? { bonusTo } : {}) }); };
  const addQuick = (q: string) => { setBonus(`${cleanBonus(bonus)}${q}`); bonusInput.current?.focus(); };
  return <dialog ref={box} className="roll-dialog" aria-labelledby="roll-dialog-title"
    onCancel={e => { e.preventDefault(); onDone(null); }}
    onKeyDown={e => { e.stopPropagation(); }}
    onClick={e => { if (e.target === box.current) onDone(null); }}>
    <form method="dialog" onSubmit={e => { e.preventDefault(); go(); }}>
      <header><Dices size={16} aria-hidden="true" /><strong id="roll-dialog-title">{ask.title}</strong>
        <button type="button" className="roll-dialog-x" aria-label="Cancel roll" onClick={() => onDone(null)}><X size={16} /></button></header>
      {parts
        ? <div className="roll-dialog-formula roll-dialog-parts" aria-live="polite" aria-label="Rolled together">{rows.map((p, i) => <p key={i}><span>{p.name}</span><code>{p.formula}</code>{i === at && mode !== "normal" && names && <small>{names[mode]}</small>}</p>)}</div>
        : <p className="roll-dialog-formula" aria-live="polite"><code>{shown}</code>{twiceNote && <small>{twiceNote}</small>}</p>}
      {names && <div className="roll-dialog-modes" role="radiogroup" aria-label={parts ? `${parts[at].name} roll mode` : "Roll mode"}>
        {(["high", "normal", "low"] as RollMode[]).map(m => <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{names[m]}</button>)}
      </div>}
      <label className="roll-dialog-field">Situational bonus
        <input ref={bonusInput} value={bonus} maxLength={BONUS_MAX} placeholder="Like +1d4 (Bless) or -2" inputMode="text" autoComplete="off" spellCheck={false} onChange={e => setBonus(e.target.value)} aria-invalid={!!error} />
      </label>
      <div className="roll-dialog-quick" aria-label="Add to the bonus">{quick.map(q => <button key={q} type="button" onClick={() => addQuick(q)}>{q.replace("-", "−")}</button>)}
        {bonus && <button type="button" className="clear" onClick={() => setBonus("")}>Clear</button>}</div>
      {parts && <div className="roll-dialog-bonus-to" role="radiogroup" aria-label="Add the bonus to"><span>Add it to</span>
        {parts.map((p, i) => <button key={i} type="button" role="radio" aria-checked={bonusTo === i} className={bonusTo === i ? "on" : ""} onClick={() => setBonusTo(i)}>{p.name}</button>)}</div>}
      {error && <p className="roll-dialog-error" role="alert">{error}</p>}
      <label className="roll-dialog-field">Note
        <input value={note} maxLength={NOTE_MAX} placeholder="What it’s for, like Attack on the goblin" autoComplete="off" onChange={e => setNote(e.target.value)} />
        <small>Goes on the roll’s name in the roll log, on Discord and in Roll20.</small>
      </label>
      {fixed ? kept && <div className="roll-dialog-description"><span>Description</span><p>{kept}</p></div>
        : describing ? <label className="roll-dialog-field">Description
          <textarea value={description} maxLength={DESCRIPTION_MAX} rows={4} placeholder="What it does, like: A bolt of lightning leaps from your gauntlet…" onChange={e => setDescription(e.target.value)} />
          <small>Shown under the result on the roll card and on Discord. Changes here are for this roll only.</small>
        </label>
        : <button type="button" className="roll-dialog-add-description" onClick={() => setDescribing(true)}><Plus size={14} aria-hidden="true" /> Add a description</button>}
      <div className="roll-dialog-options">
        <label><input type="checkbox" checked={threeD} onChange={e => { setThreeD(e.target.checked); setOwnDice3D(e.target.checked); }} /> 3D dice</label>
        <label title="Off: rolls go straight ahead, and Shift-click opens this dialog."><input type="checkbox" checked={asks} onChange={e => { setAsks(e.target.checked); setAsksBeforeRolls(e.target.checked); }} /> Ask before each roll</label>
      </div>
      <p className="roll-dialog-hint">{asks ? "Shift-click a roll to skip this." : "Rolls go straight ahead. Shift-click a roll to open this."}</p>
      <footer><button type="button" className="roll-dialog-cancel" onClick={() => onDone(null)}>Cancel</button>
        <button type="submit" className="roll-dialog-go" disabled={!!error}><Dices size={15} aria-hidden="true" /> {parts ? "Roll all" : "Roll"}</button></footer>
    </form>
  </dialog>;
}
