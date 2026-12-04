/*
 * Saved AI chats: every conversation in the AI panel is kept with its campaign, so the GM can come back
 * to it on any device, rename or delete it, and export it as Markdown, a session page or a Discord recap.
 * One small index per campaign lists the newest chats; older chats move to a second list instead of being
 * deleted. Each chat is its own file holding its latest turns; older turns move to numbered part files, so
 * nothing the GM said is ever dropped while each save stays small. Server only.
 */
import type { AppBucket } from "../storage-types.ts";
import { encyclopediaPrefix } from "../encyclopedia/store.ts";
import type { Step } from "./chat.ts";
import type { AttachmentName } from "./attachments.ts";

import { chatTitle, type ChatFolder, type ChatMeta, type SavedChat, type SavedTurn } from "./chat-text.ts";
export * from "./chat-text.ts";

/** CHAT_LIMIT chats stay in the quick index; TURN_LIMIT turns stay in the chat file, the rest move to parts of PART_SIZE. */
export const CHAT_LIMIT = 200, TURN_LIMIT = 400, PART_SIZE = 200, TITLE_MAX = 80;
/** How many chat folders a campaign can have, and how long a folder's name can be. */
export const FOLDER_LIMIT = 100, FOLDER_NAME_MAX = 60;

const dir = (owner: string, campaignId: string) => encyclopediaPrefix(owner) + `ai-chats/${encodeURIComponent(campaignId)}/`;
const indexPath = (owner: string, campaignId: string) => dir(owner, campaignId) + "index.json";
const olderPath = (owner: string, campaignId: string) => dir(owner, campaignId) + "older.json";
const foldersPath = (owner: string, campaignId: string) => dir(owner, campaignId) + "folders.json";
const chatPath = (owner: string, campaignId: string, id: string) => dir(owner, campaignId) + `${encodeURIComponent(id)}.json`;
const partPath = (owner: string, campaignId: string, id: string, n: number) => dir(owner, campaignId) + `${encodeURIComponent(id)}.part-${n}.json`;
export const isChatId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9-]{8,64}$/.test(v);
export const isFolderId = isChatId;
const json = { httpMetadata: { contentType: "application/json" } };

export function cleanTitle(v: unknown) {
  if (typeof v !== "string" || !v.trim()) throw Error("Give the chat a name.");
  return v.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
}

async function readList(bucket: AppBucket, path: string) {
  const object = await bucket.get(path);
  if (!object) return { chats: [] as ChatMeta[], etag: null as string | null };
  const saved = await object.json<{ chats?: ChatMeta[] }>();
  return { chats: Array.isArray(saved.chats) ? saved.chats : [], etag: object.etag };
}
const ifSame = (etag: string | null) => ({ onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" }, ...json });
const newest = (chats: ChatMeta[]) => chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** Changes the older-chats list with a compare-and-swap. Chats still in the index are left out of it. */
async function updateOlder(bucket: AppBucket, owner: string, campaignId: string, edit: (chats: ChatMeta[]) => ChatMeta[]) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { chats, etag } = await readList(bucket, olderPath(owner, campaignId));
    const next = edit(chats);
    if (next.length === chats.length && next.every((c, i) => c === chats[i])) return;
    if (await bucket.put(olderPath(owner, campaignId), JSON.stringify({ chats: newest(next) }), ifSame(etag))) return;
  }
  throw Error("Your saved chats are busy. Try again.");
}
/**
 * Changes the index with a compare-and-swap. Chats pushed past the limit move to the older-chats list first,
 * so a chat is never lost, even if the index save has to be retried.
 */
async function updateIndex(bucket: AppBucket, owner: string, campaignId: string, edit: (chats: ChatMeta[]) => ChatMeta[]) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { chats, etag } = await readList(bucket, indexPath(owner, campaignId));
    const next = newest(edit(chats));
    const kept = next.slice(0, CHAT_LIMIT), moved = next.slice(CHAT_LIMIT), keptIds = new Set(kept.map(c => c.id));
    if (moved.length) {
      const movedIds = new Set(moved.map(c => c.id));
      await updateOlder(bucket, owner, campaignId, older => [...moved, ...older.filter(c => !movedIds.has(c.id) && !keptIds.has(c.id))]);
    }
    if (await bucket.put(indexPath(owner, campaignId), JSON.stringify({ chats: kept }), ifSame(etag))) return kept;
  }
  throw Error("Your saved chats are busy. Try again.");
}

/** Every saved chat for the campaign, newest first: the index, then the older chats. */
export async function listChats(bucket: AppBucket, owner: string, campaignId: string) {
  const [index, older] = await Promise.all([readList(bucket, indexPath(owner, campaignId)), readList(bucket, olderPath(owner, campaignId))]);
  const ids = new Set(index.chats.map(c => c.id));
  return [...index.chats, ...newest(older.chats.filter(c => !ids.has(c.id)))];
}

/**
 * A saved chat. By default only its latest turns (what the AI panel shows); `earlier` counts the turns kept in
 * its parts. `full` reads the parts too and returns every turn, oldest first, for exports.
 */
export async function readChat(bucket: AppBucket, owner: string, campaignId: string, id: unknown, opts: { full?: boolean } = {}): Promise<SavedChat> {
  if (!isChatId(id)) throw Error("That chat is gone.");
  const object = await bucket.get(chatPath(owner, campaignId, id));
  if (!object) throw Error("That chat is gone.");
  const chat = await object.json<SavedChat>();
  if (!opts.full || !chat.parts) return chat;
  const parts = await Promise.all(Array.from({ length: chat.parts }, async (_, i) => {
    const part = await bucket.get(partPath(owner, campaignId, id, i + 1));
    return part ? (await part.json<{ turns?: SavedTurn[] }>()).turns ?? [] : [];
  }));
  return { ...chat, turns: [...parts.flat(), ...chat.turns], earlier: 0 };
}

/**
 * Adds the GM's question and the AI's answer to a chat, starting a new chat when `id` is missing or gone.
 * Returns the chat's summary for the list.
 */
export async function saveExchange(bucket: AppBucket, owner: string, campaignId: string, input: {
  id?: unknown; connectionId: string; connectionName: string; model?: string; scene?: string;
  /** For a new chat: the folder it starts in, if that folder still exists. A saved chat keeps its own folder. */
  folder?: unknown;
  /** `files`: the names of files attached to the question. The files themselves aren't saved. */
  question: string; files?: AttachmentName[]; answer: string; steps: Step[]; now?: Date; newId?: () => string;
}): Promise<ChatMeta> {
  const now = (input.now ?? new Date()).toISOString();
  let chat: SavedChat | null = null;
  if (isChatId(input.id)) chat = await readChat(bucket, owner, campaignId, input.id).catch(() => null);
  const asked: SavedTurn = { role: "user", text: input.question, at: now, ...(input.files?.length ? { files: input.files } : {}) };
  const answered: SavedTurn = { role: "assistant", text: input.answer, at: now, ...(input.steps.length ? { steps: input.steps } : {}), by: input.connectionName, ...(input.model ? { model: input.model } : {}) };
  const folder = chat ? chat.folder : isFolderId(input.folder) && (await listFolders(bucket, owner, campaignId)).some(f => f.id === input.folder) ? input.folder : undefined;
  let turns = [...(chat?.turns ?? []), asked, answered], parts = chat?.parts ?? 0, earlier = chat?.earlier ?? 0;
  const id = chat?.id ?? (input.newId ?? (() => crypto.randomUUID()))();
  // A long chat moves its oldest turns to the next part file before the chat file is shortened.
  while (turns.length > TURN_LIMIT) {
    const part = turns.slice(0, PART_SIZE);
    await bucket.put(partPath(owner, campaignId, id, parts + 1), JSON.stringify({ turns: part }), json);
    parts++; earlier += part.length; turns = turns.slice(PART_SIZE);
  }
  const meta: ChatMeta = {
    id, title: chat?.title ?? chatTitle(input.question || (input.files ?? []).map(f => f.name).join(", ")),
    connectionId: input.connectionId, connectionName: input.connectionName, ...(input.model ? { model: input.model } : {}),
    ...(input.scene ? { scene: input.scene.slice(0, 120) } : chat?.scene ? { scene: chat.scene } : {}),
    ...(folder ? { folder } : {}),
    count: earlier + turns.length, createdAt: chat?.createdAt ?? now, updatedAt: now,
  };
  await bucket.put(chatPath(owner, campaignId, meta.id), JSON.stringify({ ...meta, ...(parts ? { parts, earlier } : {}), turns }), json);
  await updateIndex(bucket, owner, campaignId, chats => [meta, ...chats.filter(c => c.id !== meta.id)]);
  return meta;
}

export async function renameChat(bucket: AppBucket, owner: string, campaignId: string, id: unknown, title: unknown) {
  const name = cleanTitle(title), chat = await readChat(bucket, owner, campaignId, id);
  await bucket.put(chatPath(owner, campaignId, chat.id), JSON.stringify({ ...chat, title: name }), json);
  const named = (chats: ChatMeta[]) => chats.map(c => c.id === chat.id ? { ...c, title: name } : c);
  await updateIndex(bucket, owner, campaignId, named);
  await updateOlder(bucket, owner, campaignId, named);
}

export async function deleteChat(bucket: AppBucket, owner: string, campaignId: string, id: unknown) {
  if (!isChatId(id)) throw Error("That chat is gone.");
  const object = await bucket.get(chatPath(owner, campaignId, id));
  const parts = object ? (await object.json<SavedChat>()).parts ?? 0 : 0;
  await updateIndex(bucket, owner, campaignId, chats => chats.filter(c => c.id !== id));
  await updateOlder(bucket, owner, campaignId, chats => chats.filter(c => c.id !== id));
  await Promise.all([chatPath(owner, campaignId, id), ...Array.from({ length: parts }, (_, i) => partPath(owner, campaignId, id, i + 1))].map(k => bucket.delete(k).catch(() => {})));
}

/** Puts a chat in a folder, or takes it out of any folder (`folder` null). */
export async function moveChat(bucket: AppBucket, owner: string, campaignId: string, id: unknown, folder: unknown) {
  const chat = await readChat(bucket, owner, campaignId, id);
  let to: string | undefined;
  if (folder !== null && folder !== undefined && folder !== "") {
    if (!isFolderId(folder) || !(await listFolders(bucket, owner, campaignId)).some(f => f.id === folder)) throw Error("That folder is gone.");
    to = folder;
  }
  const { folder: _was, ...rest } = chat;
  await bucket.put(chatPath(owner, campaignId, chat.id), JSON.stringify({ ...rest, ...(to ? { folder: to } : {}) }), json);
  const placed = (chats: ChatMeta[]) => chats.map(c => { if (c.id !== chat.id) return c; const { folder: _old, ...meta } = c; return to ? { ...meta, folder: to } : meta; });
  await updateIndex(bucket, owner, campaignId, placed);
  await updateOlder(bucket, owner, campaignId, placed);
}

/* Folders: one small list per campaign. A chat names its folder by id, so renaming a folder touches only this list. */
export function cleanFolderName(v: unknown) {
  if (typeof v !== "string" || !v.trim()) throw Error("Give the folder a name.");
  return v.replace(/\s+/g, " ").trim().slice(0, FOLDER_NAME_MAX);
}
async function readFolders(bucket: AppBucket, owner: string, campaignId: string) {
  const object = await bucket.get(foldersPath(owner, campaignId));
  if (!object) return { folders: [] as ChatFolder[], etag: null as string | null };
  const saved = await object.json<{ folders?: ChatFolder[] }>();
  return { folders: Array.isArray(saved.folders) ? saved.folders.filter(f => isFolderId(f?.id) && typeof f.name === "string") : [], etag: object.etag };
}
const byName = (folders: ChatFolder[]) => folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
export async function listFolders(bucket: AppBucket, owner: string, campaignId: string) {
  return byName((await readFolders(bucket, owner, campaignId)).folders);
}
async function updateFolders(bucket: AppBucket, owner: string, campaignId: string, edit: (folders: ChatFolder[]) => ChatFolder[]) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { folders, etag } = await readFolders(bucket, owner, campaignId);
    const next = byName(edit(folders));
    if (await bucket.put(foldersPath(owner, campaignId), JSON.stringify({ folders: next }), ifSame(etag))) return next;
  }
  throw Error("Your chat folders are busy. Try again.");
}
export async function addFolder(bucket: AppBucket, owner: string, campaignId: string, name: unknown, opts: { now?: Date; newId?: () => string } = {}) {
  const label = cleanFolderName(name), folder: ChatFolder = { id: (opts.newId ?? (() => crypto.randomUUID()))(), name: label, createdAt: (opts.now ?? new Date()).toISOString() };
  await updateFolders(bucket, owner, campaignId, folders => {
    if (folders.length >= FOLDER_LIMIT) throw Error(`A campaign can have ${FOLDER_LIMIT} chat folders.`);
    if (folders.some(f => f.name.toLowerCase() === label.toLowerCase())) throw Error(`There is already a folder called “${label}”.`);
    return [...folders, folder];
  });
  return folder;
}
export async function renameFolder(bucket: AppBucket, owner: string, campaignId: string, id: unknown, name: unknown) {
  const label = cleanFolderName(name);
  await updateFolders(bucket, owner, campaignId, folders => {
    if (!folders.some(f => f.id === id)) throw Error("That folder is gone.");
    if (folders.some(f => f.id !== id && f.name.toLowerCase() === label.toLowerCase())) throw Error(`There is already a folder called “${label}”.`);
    return folders.map(f => f.id === id ? { ...f, name: label } : f);
  });
}
/** Deletes a folder. Its chats are kept and move out to the main list. */
export async function deleteFolder(bucket: AppBucket, owner: string, campaignId: string, id: unknown) {
  if (!isFolderId(id)) throw Error("That folder is gone.");
  await updateFolders(bucket, owner, campaignId, folders => folders.filter(f => f.id !== id));
  const inside = (await listChats(bucket, owner, campaignId)).filter(c => c.folder === id);
  for (const c of inside) await moveChat(bucket, owner, campaignId, c.id, null).catch(() => {});
}
