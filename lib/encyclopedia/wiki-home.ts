import { z } from "zod";

/*
 * The Wiki's main page for a campaign (or a world, with no campaign open), set on the campaign or world as `wikiHome`.
 *
 *  - `page`: the page whose text is the main page's article. It is an ordinary Wiki page (in the campaign, or the
 *    world's lore), so it has Write, page history, links and secrets like any other. Made the first time the GM
 *    presses Write the main page.
 *  - `blocks`: what else the main page shows under or beside the article, in order. Nothing by default: the main
 *    page reads like a wiki article, and the GM adds section links, recent changes, quests and the rest from a list.
 *
 * Players never get it (player shares build their own campaign summary), and a co-GM sees the GM's choice.
 */

export const wikiHomeBlocks = ["facts", "contents", "sections", "recent", "quests", "lore", "index", "campaigns"] as const;
export type WikiHomeBlock = typeof wikiHomeBlocks[number];

export const wikiHomeSchema = z.object({
  page: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  blocks: z.array(z.enum(wikiHomeBlocks)).max(wikiHomeBlocks.length).refine(b => new Set(b).size === b.length, "A main page shows each part once"),
});
export type WikiHome = z.infer<typeof wikiHomeSchema>;

/** Name, what it is, and where it sits: `side` parts go in the column beside the article on wide screens. */
export const wikiHomeInfo: Record<WikiHomeBlock, { label: string; about: string; side: boolean; campaign?: boolean; world?: boolean }> = {
  facts: { label: "Info box", about: "The world, and how many characters, places, sessions and quests there are.", side: true },
  contents: { label: "Contents", about: "The headings of the main page, as links.", side: true },
  sections: { label: "Section links", about: "Characters, Quests, Sessions and World maps, one click away.", side: false },
  recent: { label: "Recent changes", about: "The pages written or edited most lately.", side: false },
  quests: { label: "Active quests", about: "Quests in progress and their next step.", side: true, campaign: true },
  lore: { label: "World lore", about: "Places, people and history every campaign in the world shares.", side: true, campaign: true },
  index: { label: "All pages", about: "Every page here from A to Z, grouped by type.", side: false },
  campaigns: { label: "Campaigns", about: "The campaigns in this world.", side: true, world: true },
};

/** The parts a campaign's (or, with `campaign` false, a world's) main page can show. */
export const wikiHomeChoices = (campaign: boolean) => wikiHomeBlocks.filter(b => campaign ? !wikiHomeInfo[b].world : !wikiHomeInfo[b].campaign);

/** A campaign or world without `wikiHome` has the plain article and nothing else. */
export function wikiHomeOf(home: WikiHome | undefined, campaign: boolean): WikiHome {
  const choices = wikiHomeChoices(campaign);
  return { ...(home?.page ? { page: home.page } : {}), blocks: (home?.blocks ?? []).filter(b => choices.includes(b)) };
}

/** Show or hide a part. A part added goes at the end. */
export function toggleBlock(home: WikiHome, block: WikiHomeBlock, on: boolean): WikiHome {
  const rest = home.blocks.filter(b => b !== block);
  return { ...home, blocks: on ? [...rest, block] : rest };
}

/** Move a part one place up (-1) or down (1). */
export function moveBlock(home: WikiHome, block: WikiHomeBlock, by: -1 | 1): WikiHome {
  const from = home.blocks.indexOf(block), to = from + by;
  if (from < 0 || to < 0 || to >= home.blocks.length) return home;
  const blocks = [...home.blocks];
  [blocks[from], blocks[to]] = [blocks[to], blocks[from]];
  return { ...home, blocks };
}

/** What to save: nothing when it's the plain starting main page, so untouched campaigns stay as they were. */
export function wikiHomeToSave(home: WikiHome): WikiHome | undefined {
  return home.page || home.blocks.length ? home : undefined;
}

/** The main page's own Wiki page, if it still exists in this campaign (or the world's lore). */
export function mainPageOf<E extends { id: string; worldId: string; campaignId: string | null }>(home: WikiHome | undefined, entries: readonly E[], worldId: string, campaignId: string | null): E | undefined {
  return home?.page ? entries.find(e => e.id === home.page && e.worldId === worldId && e.campaignId === campaignId) : undefined;
}

/** A copied campaign or world (import, world templates): its main page points at the copy of its page, or at none. */
export function remapWikiHome(home: WikiHome, ids: ReadonlyMap<string, string>): WikiHome {
  const page = home.page ? ids.get(home.page) : undefined;
  return { ...(page ? { page } : {}), blocks: [...home.blocks] };
}
