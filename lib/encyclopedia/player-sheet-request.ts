/*
 * The handlers behind POST /api/encyclopedia/player-sheet and /player-roll, with who is asking, the stored workspace
 * and the network passed in so they can be tested. A signed-in member only (an `m-<ref>` campaign, never a share
 * link), same-origin only, small bodies, a per-person throttle, and the member's rights read again on every request.
 * A roll is made here from the formula stored on the sheet; a total from the browser is never read.
 */
import { z } from 'zod';
import { discordTarget } from './discord-roll.ts';
import { sheetSchema } from './sheet-link.ts';
import { readPublishedSheet, SheetReadError } from './sheet-published.ts';
import { PlayerSheetError, cleanTabs, linkSheet, linkerKey, publishedLinkOf, refreshOwnSheet, rollOf, statActionOf, statRollOf, tabsSchema, unlinkSheet } from './player-sheet.ts';
import { outcomeOf } from './stat-rolls.ts';
import { rollWithMode } from './roll-mode.ts';
import { BONUS_MAX, NOTE_MAX, addBonus, noteLabel } from '../roll-dialog.ts';
import { MAX_PARTS, bonusPart, partsSummary, rollParts, withPartBonus } from '../roll-action.ts';
import { PROOF_MINUTES, checkProof, proveRoll } from './player-dice.ts';
import { createThrottle } from './throttle.ts';
import { addPlayerLog, editPlayerLog, removePlayerLog } from './quest-log.ts';
import { changePlayerTrackers } from './player-trackers.ts';
import { TrackerError, trackerColours } from './trackers.ts';
import { ItemError, inventoryActionSchema } from './items.ts';
import { changeOwnInventory, createPlayerStore, give, giveSchema, storeAction, storeActionSchema, type Actor, type Done } from './store-actions.ts';
import type { Rights } from './player-edit.ts';
import type { Workspace } from './world-model.ts';

export type Member = { owner: string; campaignId: string; userId: string; name: string; rights: Rights };
export type Deps = {
  /** The signed-in member for this campaign ref, "signedOut", or null (not a member, or may not open the player pages). */
  member: (ref: string) => Promise<Member | 'signedOut' | null>;
  sameOrigin: (r: Request) => boolean;
  store: { read: (owner: string) => Promise<{ data: Workspace; revision: number }>; save: (owner: string, data: Workspace, revision: number, who: { name: string; as: 'player' }) => Promise<unknown> };
  read?: typeof readPublishedSheet;
  post?: (m: Member, post: { kind: 'roll'; title: string; formula: string; total: number; detail: string; who: string; avatarOf: string; description?: string; parts?: { name: string; formula: string; total: number; detail: string }[] }) => Promise<{ skipped: boolean }>;
  random?: () => number;
  now?: number;
};

export const SHEET_BODY = 1_000_000, ROLL_BODY = 2000, DICE_BODY = 4000, LOG_BODY = 12_000, TRACKER_BODY = 1000, ITEMS_BODY = 16_000;
const readThrottle = createThrottle(5, 10_000), writeThrottle = createThrottle(20, 10_000), rollThrottle = createThrottle(10, 10_000), sendThrottle = createThrottle(10, 10_000), logThrottle = createThrottle(10, 10_000), trackerThrottle = createThrottle(30, 10_000), itemsThrottle = createThrottle(30, 10_000);
export const resetThrottles = () => { readThrottle.reset(); writeThrottle.reset(); rollThrottle.reset(); sendThrottle.reset(); logThrottle.reset(); trackerThrottle.reset(); itemsThrottle.reset(); };

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
const ref = z.string().regex(/^[a-f0-9]{64}$/), id = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const sheetAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read'), ref, link: z.string().max(1000) }),
  z.object({ action: z.literal('link'), ref, entryId: id, sheet: z.unknown() }),
  z.object({ action: z.literal('refresh'), ref, entryId: id, tabs: tabsSchema.optional() }),
  z.object({ action: z.literal('unlink'), ref, entryId: id }),
]);
const mode = z.enum(['normal', 'high', 'low']);
// From the roll dialog: a situational bonus added to the stored dice (like +1d4) and a note for the roll's label.
const extra = { bonus: z.string().max(BONUS_MAX + 10).optional(), note: z.string().max(NOTE_MAX * 2).optional() };
const rollAction = z.union([
  z.object({ ref, entryId: id, itemId: id, mode, ...extra }),
  // A roll from the campaign's stat sheet: the stat and the roll's name; the dice are worked out here.
  z.object({ ref, entryId: id, statId: id, rollName: z.string().trim().min(1).max(40), mode, ...extra }),
  // A stat whose rolls go together (Attack and Damage): all of them at once. The bonus goes on the part `bonusTo` names.
  z.object({ ref, entryId: id, statId: id, together: z.literal(true), bonusTo: z.number().int().min(0).max(MAX_PARTS - 1).optional(), mode, ...extra }),
]);
const noLongerMember = 'You can no longer open this campaign. You may have left it, or the GM changed what your group can see.';

async function start(request: Request, deps: Deps, cap: number) {
  if (!deps.sameOrigin(request)) return { fail: json({ error: 'A same-origin request is required.' }, 403) };
  if (Number(request.headers.get('content-length') ?? 0) > cap) return { fail: json({ error: 'That request is too large.' }, 413) };
  const text = await request.text();
  if (text.length > cap) return { fail: json({ error: 'That request is too large.' }, 413) };
  return { text };
}
async function memberOf(deps: Deps, r: string, signIn = 'Sign in to use your character sheet.') {
  const m = await deps.member(r);
  if (m === 'signedOut') return { fail: json({ error: signIn }, 401) };
  return m ? { m } : { fail: json({ error: noLongerMember }, 404) };
}
const failure = (e: unknown, fallback: string) =>
  e instanceof PlayerSheetError || e instanceof TrackerError || e instanceof ItemError ? json({ error: e.message }, e.status)
  : e instanceof SheetReadError || e instanceof BonusError ? json({ error: e.message }, 400)
  : e instanceof z.ZodError || e instanceof SyntaxError ? json({ error: 'That request isn’t valid.' }, 400)
  : json({ error: fallback }, 500);

export async function handlePlayerSheet(request: Request, deps: Deps) {
  try {
    const got = await start(request, deps, SHEET_BODY);
    if (got.fail) return got.fail;
    const body = sheetAction.parse(JSON.parse(got.text)), found = await memberOf(deps, body.ref);
    if (found.fail) return found.fail;
    const m = found.m, linker = linkerKey(m.owner, m.campaignId, m.userId), who = { name: m.name, as: 'player' as const };
    // Reading a published link costs a trip to Google: that is the tight limit. Anything else is a save.
    const draft = body.action === 'link' ? sheetSchema.safeParse(body.sheet) : null, linkUrl = draft?.success && draft.data.source === 'published' ? draft.data.publishedUrl : undefined;
    const reads = body.action === 'read' || (body.action === 'refresh' && !body.tabs) || !!linkUrl;
    if ((reads ? readThrottle : writeThrottle).hit(m.userId, deps.now)) return json({ error: 'Too many changes too quickly. Wait a few seconds and try again.' }, 429);
    const read = deps.read ?? readPublishedSheet;

    if (body.action === 'read') {
      if (!m.rights.edit.size) return json({ error: 'You can’t change any character here. Ask your GM.' }, 403);
      return json(await read(body.link));
    }
    let tabs = body.action === 'refresh' && body.tabs ? cleanTabs(body.tabs) : undefined;
    if (body.action === 'refresh' && !tabs) {
      const link = publishedLinkOf((await deps.store.read(m.owner)).data, m.campaignId, m.rights, linker, body.entryId);
      if (!link) return json({ error: 'That sheet is read from your Google account. Press Refresh again after signing in.' }, 400);
      tabs = (await read(link)).tabs;
    }
    const linkTabs = linkUrl ? (await read(linkUrl)).tabs : undefined;
    let missing: string[] = [];
    // Changes only this page's sheet, on the newest copy, so a save that crossed someone else's tries again.
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, revision } = await deps.store.read(m.owner);
      let next: Workspace;
      if (body.action === 'link') next = linkSheet(data, m.campaignId, m.rights, linker, m, { entryId: body.entryId, sheet: body.sheet, tabs: linkTabs });
      else if (body.action === 'unlink') next = unlinkSheet(data, m.campaignId, m.rights, linker, body.entryId);
      else { const r = refreshOwnSheet(data, m.campaignId, m.rights, linker, body.entryId, tabs ?? []); next = r.data; missing = r.missing; }
      if (await deps.store.save(m.owner, next, revision, who)) return json({ ok: true, ...(missing.length ? { missing } : {}) });
    }
    return json({ error: 'The campaign is busy. Try again in a moment.' }, 409);
  } catch (e) { return failure(e, 'Could not save your sheet. Keep this tab open and try again.'); }
}

class BonusError extends Error {}
/** The stored dice with the roll dialog's bonus (the player's own, shown in the formula, so the GM sees it on Discord). Checked before anything is spent. */
function withBonus(formula: string, bonus: string | undefined) {
  if (!bonus?.trim()) return formula;
  try { return addBonus(formula, bonus); } catch (e) { throw new BonusError(e instanceof Error ? e.message : 'That bonus can’t be added to this roll.'); }
}

export async function handlePlayerRoll(request: Request, deps: Deps) {
  try {
    const got = await start(request, deps, ROLL_BODY);
    if (got.fail) return got.fail;
    const body = rollAction.parse(JSON.parse(got.text)), found = await memberOf(deps, body.ref);
    if (found.fail) return found.fail;
    const m = found.m;
    if (rollThrottle.hit(m.userId, deps.now)) return json({ error: 'Rolling too quickly. Wait a few seconds and try again.' }, 429);
    if ('together' in body) return await rollStatAction(body, m, deps);
    let data: Workspace, target: { entryId: string; character: string; name: string; formula: string }, need: Parameters<typeof outcomeOf>[1], spent: { label: string; n: number } | undefined;
    if ('statId' in body) {
      // A stat that spends from a tracker lowers it first, on the newest copy, so a save that crossed another tries again.
      let done = false;
      for (let attempt = 0; attempt < 4 && !done; attempt++) {
        const read = await deps.store.read(m.owner), got = statRollOf(read.data, m.campaignId, m.rights, body.entryId, body.statId, body.rollName);
        data = read.data; target = { entryId: got.entryId, character: got.character, name: got.name, formula: withBonus(got.dice, body.bonus) }; need = got.need; spent = got.spent;
        done = !got.spent || !!await deps.store.save(m.owner, got.spend(read.data), read.revision, { name: m.name, as: 'player' });
      }
      if (!done) return json({ error: 'The campaign is busy. Try again in a moment.' }, 409);
    } else {
      data = (await deps.store.read(m.owner)).data;
      const item = rollOf(data, m.campaignId, m.rights, linkerKey(m.owner, m.campaignId, m.userId), body.entryId, body.itemId);
      target = { ...item, formula: withBonus(item.formula, body.bonus) };
    }
    const rolled = rollWithMode(target!.formula, body.mode, deps.random), outcome = outcomeOf(rolled.total, need);
    const title = noteLabel(`${target!.character} · ${target!.name}`, plainLabel(body.note, NOTE_MAX)), detail = [rolled.detail, outcome?.text, spent ? `spent ${spent.n} ${spent.label}` : ''].filter(Boolean).join(' · ');
    // The server's roll is the one that counts. With no Discord channel set up it is still rolled and returned.
    let discord: 'sent' | 'skipped' | 'none' | 'failed' = 'none';
    let channel = true;
    try { discordTarget(data!, m.campaignId); } catch { channel = false; }
    if (channel && deps.post) {
      try { discord = (await deps.post(m, { kind: 'roll', title, formula: rolled.formula, total: rolled.total, detail, who: target!.character, avatarOf: target!.entryId })).skipped ? 'skipped' : 'sent'; }
      catch { discord = 'failed'; }
    }
    return json({ title, formula: rolled.formula, total: rolled.total, detail: rolled.detail, breakdown: rolled.breakdown, dice: rolled.dice.slice(0, 100), discord, ...(outcome ? { outcome } : {}), ...(spent ? { spent } : {}) });
  } catch (e) { return failure(e, 'Could not roll. Try again.'); }
}

/** A stat's rolls made together as one action: rolled here from the stored sheet, posted as one card with the stat's description. */
async function rollStatAction(body: { entryId: string; statId: string; bonusTo?: number; mode: 'normal' | 'high' | 'low'; bonus?: string; note?: string }, m: Member, deps: Deps) {
  let data: Workspace | undefined, got: ReturnType<typeof statActionOf> | undefined, parts: { name: string; formula: string }[] = [], done = false;
  for (let attempt = 0; attempt < 4 && !done; attempt++) {
    const read = await deps.store.read(m.owner);
    data = read.data; got = statActionOf(read.data, m.campaignId, m.rights, body.entryId, body.statId);
    const to = body.bonusTo !== undefined && body.bonusTo < got.parts.length ? body.bonusTo : bonusPart(got.parts);
    try { parts = body.bonus?.trim() ? withPartBonus(got.parts, body.bonus, to) : got.parts; } catch (e) { throw new BonusError(e instanceof Error ? e.message : 'That bonus can’t be added to this roll.'); }
    done = !got.spent || !!await deps.store.save(m.owner, got.spend(read.data), read.revision, { name: m.name, as: 'player' });
  }
  if (!done || !got || !data) return json({ error: 'The campaign is busy. Try again in a moment.' }, 409);
  const action = got, r = rollParts(parts, body.mode, deps.random, (i, total) => outcomeOf(total, action.needs[i]));
  const first = r.parts[0], title = noteLabel(`${got.character} · ${got.name}`, plainLabel(body.note, NOTE_MAX));
  const detail = [partsSummary(r.parts), got.spent ? `spent ${got.spent.n} ${got.spent.label}` : ''].filter(Boolean).join(' · ');
  const posted = r.parts.map(p => ({ name: p.name, formula: p.formula, total: p.total, detail: [p.detail, p.outcome?.text].filter(Boolean).join(' · ').slice(0, 400) }));
  let discord: 'sent' | 'skipped' | 'none' | 'failed' = 'none', channel = true;
  try { discordTarget(data, m.campaignId); } catch { channel = false; }
  if (channel && deps.post) {
    try { discord = (await deps.post(m, { kind: 'roll', title, formula: first.formula, total: first.total, detail, who: got.character, avatarOf: got.entryId, parts: posted, ...(got.description ? { description: got.description } : {}) })).skipped ? 'skipped' : 'sent'; }
    catch { discord = 'failed'; }
  }
  return json({ title, formula: first.formula, total: first.total, detail: partsSummary(r.parts), parts: r.parts, ...(got.description ? { description: got.description } : {}), breakdowns: r.rolled.map(x => x.breakdown), dice: r.rolled.flatMap(x => x.dice).slice(0, 100), discord, ...(got.spent ? { spent: got.spent } : {}) });
}

const diceAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('roll'), ref, formula: z.string().trim().min(1).max(200), label: z.string().max(120).optional() }),
  z.object({ action: z.literal('send'), ref, label: z.string().max(120).optional(),
    proof: z.object({ formula: z.string().max(200), total: z.number().finite(), detail: z.string().max(1200), at: z.number().int(), sig: z.string().regex(/^[a-f0-9]{64}$/) }) }),
]);
/** Proofs already posted, with when they were made. Per server instance: another instance may post the same roll twice (a duplicate, never a forgery). */
const sent = new Map<string, number>();
const forget = (now: number) => { for (const [sig, at] of sent) if (now - at > PROOF_MINUTES * 60_000) sent.delete(sig); };
const oneLine = (text: string | undefined, max: number) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** A label a member typed, without Discord's text-formatting characters. */
const plainLabel = (text: string | undefined, max: number) => oneLine((text ?? '').replace(/[*_~`|>#]/g, ''), max);

/**
 * POST /api/encyclopedia/player-dice: a signed-in member's own dice tray. `roll` rolls any formula here (the dice limits
 * of parseDice apply) and returns the result with a proof; nothing is posted. `send` posts a rolled result to the campaign's
 * Discord, titled "<member name> · <label or formula>", after checking the proof. A total from the browser is never read.
 */
export async function handlePlayerDice(request: Request, deps: Deps) {
  try {
    const got = await start(request, deps, DICE_BODY);
    if (got.fail) return got.fail;
    const body = diceAction.parse(JSON.parse(got.text)), found = await memberOf(deps, body.ref);
    if (found.fail) return found.fail;
    const m = found.m, who = { owner: m.owner, campaignId: m.campaignId, userId: m.userId }, now = deps.now ?? Date.now();
    if ((body.action === 'send' ? sendThrottle : rollThrottle).hit(m.userId, deps.now)) return json({ error: 'Rolling too quickly. Wait a few seconds and try again.' }, 429);
    const { data } = await deps.store.read(m.owner);
    let channel = true;
    try { discordTarget(data, m.campaignId); } catch { channel = false; }
    const title = (formula: string) => `${oneLine(m.name, 60) || 'A player'} · ${plainLabel(body.label, 80) || formula}`;
    if (body.action === 'roll') {
      let rolled;
      try { rolled = rollWithMode(body.formula, 'normal', deps.random); } catch (e) { return json({ error: e instanceof Error ? e.message : 'That formula can’t be rolled.' }, 400); }
      const proof = proveRoll(who, { formula: rolled.formula, total: rolled.total, detail: rolled.detail.slice(0, 1200) }, now);
      return json({ title: title(rolled.formula), formula: rolled.formula, total: rolled.total, detail: proof.detail, proof, discord: channel ? 'available' : 'none' });
    }
    const p = body.proof;
    if (!checkProof(who, p, now)) return json({ error: 'This roll can no longer be sent. Roll again.' }, 400);
    forget(now);
    if (sent.has(p.sig)) return json({ error: 'This roll was already sent.' }, 409);
    if (!channel || !deps.post) return json({ error: 'This campaign has no Discord channel set up.' }, 400);
    sent.set(p.sig, p.at);
    let result;
    try { result = await deps.post(m, { kind: 'roll', title: title(p.formula), formula: p.formula, total: p.total, detail: p.detail, who: oneLine(m.name, 60) || 'A player', avatarOf: '' }); }
    catch { sent.delete(p.sig); return json({ error: 'Could not post to Discord. Try again.' }, 502); }
    return json({ discord: result.skipped ? 'skipped' : 'sent' });
  } catch (e) { return failure(e, 'Could not roll. Try again.'); }
}

const logAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), ref, entryId: id, text: z.string().max(4000) }),
  z.object({ action: z.literal('edit'), ref, entryId: id, logId: id, text: z.string().max(4000) }),
  z.object({ action: z.literal('remove'), ref, entryId: id, logId: id }),
]);
/**
 * POST /api/encyclopedia/player-quest-log: a signed-in member writing in the Log of a quest they can read on the player
 * pages (lib/encyclopedia/quest-log.ts). Their own entries only, always shared, with the member's name from the member list.
 */
export async function handlePlayerQuestLog(request: Request, deps: Deps) {
  try {
    const got = await start(request, deps, LOG_BODY);
    if (got.fail) return got.fail;
    const body = logAction.parse(JSON.parse(got.text)), found = await memberOf(deps, body.ref, 'Sign in to write in the log.');
    if (found.fail) return found.fail;
    const m = found.m, linker = linkerKey(m.owner, m.campaignId, m.userId), who = { name: m.name, as: 'player' as const };
    if (logThrottle.hit(m.userId, deps.now)) return json({ error: 'Writing too quickly. Wait a few seconds and try again.' }, 429);
    const now = new Date(deps.now ?? Date.now());
    // Changes only this quest's log, on the newest copy, so a save that crossed someone else's tries again.
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, revision } = await deps.store.read(m.owner);
      const next = body.action === 'add' ? addPlayerLog(data, m.campaignId, m.rights, linker, m, body.entryId, body.text, now)
        : body.action === 'edit' ? editPlayerLog(data, m.campaignId, m.rights, linker, body.entryId, body.logId, body.text, now)
        : removePlayerLog(data, m.campaignId, m.rights, linker, body.entryId, body.logId);
      if (await deps.store.save(m.owner, next, revision, who)) return json({ ok: true });
    }
    return json({ error: 'The campaign is busy. Try again in a moment.' }, 409);
  } catch (e) { return failure(e, 'Could not save to the log. Keep this tab open and try again.'); }
}

const trackerFields = { label: z.string().max(40), shape: z.enum(['bar', 'pips']), colour: z.enum(trackerColours), max: z.number().int().min(1).max(1000) };
const trackerAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), ref, entryId: id, tracker: z.object(trackerFields) }),
  z.object({ action: z.literal('edit'), ref, entryId: id, trackerId: id, tracker: z.object(trackerFields).partial() }),
  z.object({ action: z.literal('set'), ref, entryId: id, trackerId: id, value: z.number().int().min(0).max(1000) }),
  z.object({ action: z.literal('remove'), ref, entryId: id, trackerId: id }),
]);
/**
 * POST /api/encyclopedia/player-tracker: a signed-in member changing the shown trackers (Shields, Stress…) on a character
 * they may edit (lib/encyclopedia/player-trackers.ts). GM-only trackers can't be reached from here.
 */
export async function handlePlayerTracker(request: Request, deps: Deps) {
  try {
    const got = await start(request, deps, TRACKER_BODY);
    if (got.fail) return got.fail;
    const body = trackerAction.parse(JSON.parse(got.text)), found = await memberOf(deps, body.ref, 'Sign in to change your trackers.');
    if (found.fail) return found.fail;
    const m = found.m, who = { name: m.name, as: 'player' as const };
    if (trackerThrottle.hit(m.userId, deps.now)) return json({ error: 'Too many changes too quickly. Wait a few seconds and try again.' }, 429);
    const { ref: _ref, entryId, ...change } = body;
    void _ref;
    // Changes only this character's trackers, on the newest copy, so a save that crossed someone else's tries again.
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, revision } = await deps.store.read(m.owner);
      const next = changePlayerTrackers(data, m.campaignId, m.rights, entryId, change);
      if (await deps.store.save(m.owner, next, revision, who)) return json({ ok: true });
    }
    return json({ error: 'The campaign is busy. Try again in a moment.' }, 409);
  } catch (e) { return failure(e, 'Could not save the tracker. Try again.'); }
}

const itemsAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('inventory'), ref, as: id, change: inventoryActionSchema }),
  z.object({ kind: z.literal('give'), ref, give: giveSchema }),
  z.object({ kind: z.literal('store'), ref, change: storeActionSchema }),
  z.object({ kind: z.literal('create'), ref, as: id, type: z.enum(['shop', 'container', 'stash']), title: z.string().trim().min(1).max(160), shared: z.boolean() }),
]);
/**
 * POST /api/encyclopedia/player-tracker?items (the trackers route, so no new function is deployed): a signed-in member's character changes its inventory or spells, gives to another
 * character, uses a store (buy, sell, take, put in, open, haggle…), runs its own stall, or sets up a store. Everything
 * is checked in store-actions.ts against the member's rights, read again here; prices and rolls are worked out here.
 */
export async function handlePlayerItems(request: Request, deps: Deps) {
  try {
    const got = await start(request, deps, ITEMS_BODY);
    if (got.fail) return got.fail;
    const body = itemsAction.parse(JSON.parse(got.text)), found = await memberOf(deps, body.ref, 'Sign in to change your character’s things.');
    if (found.fail) return found.fail;
    const m = found.m, who = { name: m.name, as: 'player' as const };
    if (itemsThrottle.hit(m.userId, deps.now)) return json({ error: 'Too many changes too quickly. Wait a few seconds and try again.' }, 429);
    const actor: Actor = { gm: false, name: m.name, mine: m.rights.edit }, ctx = { newId: () => crypto.randomUUID(), now: deps.now, random: deps.random };
    // On the newest copy each time, so a save that crossed someone else's tries again (a roll is made again too).
    for (let attempt = 0; attempt < 4; attempt++) {
      const { data, revision } = await deps.store.read(m.owner);
      const r: Done & { id?: string } = body.kind === 'inventory' ? changeOwnInventory(data, m.campaignId, actor, body.as, body.change, ctx)
        : body.kind === 'give' ? give(data, m.campaignId, actor, body.give, ctx)
        : body.kind === 'store' ? storeAction(data, m.campaignId, actor, body.change, ctx)
        : createPlayerStore(data, m.campaignId, actor, { as: body.as, type: body.type, title: body.title, shared: body.shared }, ctx);
      if (await deps.store.save(m.owner, r.data, revision, who)) return json({ ok: true, said: r.said, ...(r.roll ? { roll: r.roll } : {}), ...(r.id ? { id: r.id } : {}) });
    }
    return json({ error: 'The campaign is busy. Try again in a moment.' }, 409);
  } catch (e) { return failure(e, 'Could not save that. Try again.'); }
}

/** The player-tracker route: `?items` is inventory, spells, giving and stores; anything else is a tracker change. */
export const handlePlayerCharacter = (request: Request, deps: Deps) => new URL(request.url).searchParams.has('items') ? handlePlayerItems(request, deps) : handlePlayerTracker(request, deps);
