"use client";
/*
 * The Wiki's main page for a campaign (or a world, with no campaign open): the hero with the campaign's banner
 * picture behind its name, then a wiki article the GM writes (an ordinary page, lib/encyclopedia/wiki-home.ts).
 * Everything else (section links, recent changes, active quests, world lore, an info box, contents, every page
 * A to Z) is added from Add to page, under the article or beside it.
 *
 * The GM changes the banner right here (Banner, or a picture dropped on the hero); it's the campaign's look
 * (campaign.look.banner), the same one Look and the Admin CP's Banner tab set. A live campaign theme draws its own art
 * in the hero; a banner picture takes its place.
 */
import { usePagesIn } from "./page-counts";
import { useCallback, useEffect, useRef, useState, type ComponentType, type DragEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, BookOpen, Check, ChevronRight, Flag, Goal, ImagePlus, LayoutGrid, Map as MapIcon, Move, Palette, Pencil, Plus, RotateCcw, ScrollText, Settings, Trash2, Users } from "lucide-react";
import type { Campaign, Entry, Workspace, World } from "@/lib/encyclopedia/world-model";
import type { Look } from "@/lib/encyclopedia/look";
import { column, nextStep, questProgress } from "@/lib/encyclopedia/quests";
import { uploadMapImage } from "./map-transfer";
import { usePopover } from "./page-look";
import { openThemeEditor } from "../campaign-theme-dock";
import { useHeroPicture } from "./look-section";
import { BannerZoom, useBannerDrag } from "../banner-frame";
import { cleanFraming } from "@/lib/banner-frame";
import { contents, wikiBlocks } from "@/lib/encyclopedia/markup";
import { moveBlock, toggleBlock, wikiHomeChoices, wikiHomeInfo, type WikiHome, type WikiHomeBlock } from "@/lib/encyclopedia/wiki-home";
import { ArticleBody } from "./article-body";
import { scrollToHeading } from "./wiki-prose";
import "./campaign-home.css";

type Kind = Entry["kind"];
type Section = "characters" | "quests" | "sessions" | "maps";
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** "3 days ago", from an ISO time. */
export function updatedAgo(iso: string, now = Date.now()) {
  const s = Math.round((new Date(iso).getTime() - now) / 1000);
  if (!Number.isFinite(s)) return "";
  if (s > -45) return "just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of [["minute", 60], ["hour", 3600], ["day", 86400], ["week", 604800], ["month", 2629800], ["year", 31557600]] as const) {
    const next = { minute: 3600, hour: 86400, day: 604800, week: 2629800, month: 31557600, year: Infinity }[unit];
    if (-s < next) return rtf.format(Math.round(s / size), unit);
  }
  return "";
}

export function CampaignHome({ data, world, campaign, worldId, scope, shown, linkedWorlds, gm, icons, labels, excerpt, home, mainPage, onHome, onWrite, onBody, onCreate, onOpen, onNew, onEdit, onExplore, onCampaign, onNewCampaign, onSection, onUnlink, setLook }: {
  data: Workspace; world: World; campaign: Campaign | null; worldId: string;
  /** Pages in this campaign (or the world's own lore, with no campaign open). */
  scope: Entry[];
  /** Everything readable here: the campaign's pages and the lore it uses. */
  shown: Entry[];
  linkedWorlds: World[];
  /** Whoever is looking may change the campaign's details and look (not a co-GM). */
  gm: boolean;
  icons: Record<Kind, ComponentType<{ size?: number }>>; labels: Record<Kind, string>;
  excerpt: (e: Entry) => string;
  /** What the main page shows besides its article (lib/encyclopedia/wiki-home.ts), and its article's own page. */
  home: WikiHome; mainPage: Entry | undefined;
  onHome: (home: WikiHome) => void;
  /** Open the main page's article for writing, making its page the first time. */
  onWrite: () => void;
  /** A ticked box in the article. */
  onBody: (body: string) => void;
  /** A link in the article to a page that doesn't exist yet. */
  onCreate: (title: string) => void;
  onOpen: (id: string) => void; onNew: (kind?: Kind, shared?: boolean) => void; onEdit: () => void; onExplore: () => void;
  onCampaign: (id: string) => void; onNewCampaign: () => void; onSection: (s: Section) => void; onUnlink: (worldId: string) => void;
  setLook: (look: Look | undefined) => void;
}) {
  const pagesIn = usePagesIn(data);
  const pages = (list: Entry[]) => list.filter(e => e.kind !== "folder" && e.id !== mainPage?.id);
  const recent = pages(scope).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
  const lore = pages(shown.filter(e => e.campaignId === null)).sort((a, b) => Number(a.worldId !== worldId) - Number(b.worldId !== worldId) || b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
  const active = campaign ? column(data, worldId, campaign.id, "active") : [];
  const sessions = pages(scope).filter(e => e.kind === "session").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const count = (kind: Kind) => shown.filter(e => e.kind === kind).length;
  const campaigns = data.campaigns.filter(c => c.worldId === worldId);
  const tiles: { id: string; Icon: ComponentType<{ size?: number }>; label: string; sub: string; go: () => void }[] = [
    { id: "characters", Icon: Users, label: "Characters", sub: count("character") ? plural(count("character"), "page") : "Add a character", go: () => onSection("characters") },
    ...(campaign ? [
      { id: "quests", Icon: Goal, label: "Quests", sub: active.length ? `${active.length} active` : "None active", go: () => onSection("quests") },
      { id: "sessions", Icon: ScrollText, label: "Sessions", sub: sessions.length ? plural(sessions.length, "recap") : "Write the first recap", go: () => onSection("sessions") },
    ] : [
      { id: "campaigns", Icon: Flag, label: "Campaigns", sub: campaigns.length ? plural(campaigns.length, "campaign") : "Begin a campaign", go: () => campaigns[0] ? onCampaign(campaigns[0].id) : onNewCampaign() },
    ]),
    { id: "maps", Icon: MapIcon, label: "World maps", sub: count("map") ? plural(count("map"), "world map") : "Add a world map", go: () => onSection("maps") },
  ];
  const icon = (kind: Kind) => { const I = icons[kind]; return <I size={16} />; };
  const where = campaign?.name ?? world.name;
  const heads = mainPage?.body ? contents(wikiBlocks(mainPage.body)).filter(h => h.level <= 3) : [];
  const written = !!mainPage?.body.trim();
  const canWrite = gm || !!mainPage;

  const blocks: Record<WikiHomeBlock, () => ReactNode> = {
    facts: () => <table className="wiki-infobox"><caption>{where}</caption><tbody>
      {campaign && <tr><th scope="row">World</th><td><button className="wiki-link" onClick={onExplore}>{world.name}</button></td></tr>}
      {!campaign && <tr><th scope="row">Campaigns</th><td>{campaigns.length}</td></tr>}
      <tr><th scope="row">Characters</th><td>{count("character")}</td></tr>
      <tr><th scope="row">Places</th><td>{count("place")}</td></tr>
      {campaign && <tr><th scope="row">Sessions</th><td>{sessions.length}</td></tr>}
      {campaign && <tr><th scope="row">Active quests</th><td>{active.length}</td></tr>}
      <tr><th scope="row">Pages</th><td>{pages(scope).length}</td></tr>
      {recent[0] && <tr><th scope="row">Last edited</th><td>{updatedAgo(recent[0].updatedAt)}</td></tr>}
    </tbody></table>,
    contents: () => heads.length ? <nav className="wiki-toc" aria-label="Contents"><ol>{heads.map(h => <li key={h.id} className={h.level === 3 ? "sub" : ""}><button className="wiki-link" onClick={() => scrollToHeading(h.id)}>{h.text}</button></li>)}</ol></nav>
      : <p className="home-quiet">Headings you write on the main page (a line starting with #) are listed here.</p>,
    sections: () => <nav className="home-shelf" aria-label="Sections">{tiles.map(t => <button key={t.id} className="home-shelf-item" onClick={t.go}>
      <t.Icon size={18} />
      <span className="home-shelf-text"><span className="home-shelf-label">{t.label}</span><small>{t.sub}</small></span>
      <ChevronRight size={15} className="home-shelf-go" />
    </button>)}</nav>,
    recent: () => recent.length ? <ul className="home-recent">{recent.map(e => <li key={e.id}><button onClick={() => onOpen(e.id)}>
      <span className={`entry-icon ${e.kind}`}>{icon(e.kind)}</span>
      <span className="home-recent-text"><strong>{e.title}</strong><span className="home-recent-meta">{labels[e.kind]}<span aria-hidden="true"> · </span>edited {updatedAgo(e.updatedAt)}</span>{excerpt(e) && <span className="home-recent-excerpt">{excerpt(e)}</span>}</span>
      <ChevronRight size={16} className="home-go" />
    </button></li>)}</ul> : <p className="home-quiet">Nothing written here yet.</p>,
    quests: () => <>{active.length ? <ul className="home-quests">{active.slice(0, 4).map(({ entry: e, quest: q }) => { const p = questProgress(q), step = nextStep(q); return <li key={e.id}><button onClick={() => onOpen(e.id)}>
      <strong>{e.title}</strong>
      {step && <span className="home-quest-step">Next: {step}</span>}
      {p.total > 0 && <span className="home-quest-progress"><span className="home-meter" aria-hidden="true"><i style={{ width: `${Math.round(p.done / p.total * 100)}%` }} /></span>{p.done} of {plural(p.total, "goal")}</span>}
    </button></li>; })}</ul>
      : <p className="home-quiet">No quests in progress. <button className="text-button home-add" onClick={() => onNew("quest")}>Add a quest</button></p>}
      {active.length > 4 && <button className="text-button home-more" onClick={() => onSection("quests")}>{plural(active.length - 4, "more active quest")}</button>}</>,
    lore: () => lore.length ? <ul className="home-lore">{lore.map(e => <li key={e.id}><button onClick={() => onOpen(e.id)}>{icon(e.kind)}<span>{e.title}<small>{labels[e.kind]}{e.worldId !== worldId ? ` from ${data.worlds.find(w => w.id === e.worldId)?.name ?? "a linked world"}` : ""}</small></span><ChevronRight size={15} className="home-go" /></button></li>)}</ul>
      : <p className="home-quiet">Places, people and history every campaign in {world.name} shares. <button className="text-button home-add" onClick={() => onNew("lore", true)}>Add world lore</button></p>,
    index: () => <PageIndex list={pages(scope)} labels={labels} onOpen={onOpen} />,
    campaigns: () => campaigns.length ? <ul className="home-lore">{campaigns.map(c => <li key={c.id}><button onClick={() => onCampaign(c.id)}><Flag size={16} /><span>{c.name}<small>{plural(pagesIn(c.id), "page")}</small></span><ChevronRight size={15} className="home-go" /></button></li>)}</ul>
      : <p className="home-quiet">No campaigns in {world.name} yet. <button className="text-button home-add" onClick={onNewCampaign}>Begin one</button></p>,
  };
  const heading: Partial<Record<WikiHomeBlock, ReactNode>> = {
    recent: <button className="text-button" onClick={() => onNew()}><Plus size={14} /> New page</button>,
    quests: <button className="text-button" onClick={() => onSection("quests")}>Quest board <ArrowUpRight size={14} /></button>,
    lore: <button className="text-button" onClick={onExplore}>{world.name} <ArrowUpRight size={14} /></button>,
    campaigns: <button className="text-button home-add" onClick={onNewCampaign}>Begin another <Plus size={14} /></button>,
  };
  const block = (b: WikiHomeBlock) => <section key={b} className={`wiki-home-block block-${b}`} aria-labelledby={`wiki-home-${b}`}>
    <div className="wiki-home-block-head"><h2 id={`wiki-home-${b}`}>{wikiHomeInfo[b].label}</h2>{heading[b]}</div>
    {blocks[b]()}
  </section>;
  const main = home.blocks.filter(b => !wikiHomeInfo[b].side), side = home.blocks.filter(b => wikiHomeInfo[b].side);

  return <section className="page-content dashboard campaign-home wiki-home">
    <Hero world={world} campaign={campaign} linkedWorlds={linkedWorlds} gm={gm} onEdit={onEdit} onUnlink={onUnlink} setLook={setLook} />

    <div className="wiki-home-tabs" role="toolbar" aria-label="Main page">
      <span className="wiki-home-tab on" aria-current="page"><BookOpen size={14} aria-hidden="true" /> Main page</span>
      <span className="wiki-home-tabs-gap" />
      {canWrite && <button className="wiki-home-tab" onClick={onWrite}><Pencil size={14} aria-hidden="true" /> {written ? "Edit" : "Write"}</button>}
      {gm && <AddToPage home={home} campaign={!!campaign} onHome={onHome} />}
    </div>

    <div className={`wiki-home-body${side.length ? " has-side" : ""}`}>
      <div className="wiki-home-main">
        {written ? <article className="prose wiki-home-article"><ArticleBody entry={mainPage!} data={data} onOpen={onOpen} onChange={onBody} onCreate={onCreate} /></article>
          : <div className="wiki-home-empty">
            <p><strong>This is the main page of {where}.</strong> {canWrite ? `Write a welcome, what the story is about and links to the pages that matter most. Then pick what else it shows, such as recent changes or ${campaign ? "active quests" : "its campaigns"}, from Add to page.` : "Nothing is written on it yet."}</p>
            {canWrite && <div className="home-starters">
              <button className="button small primary" onClick={onWrite}><Pencil size={14} /> Write the main page</button>
              {!scope.some(e => e.kind !== "folder") && (campaign ? [["session", "Session recap"], ["character", "Character"], ["place", "Place"], ["quest", "Quest"]] as const : [["place", "Place"], ["character", "Character"], ["faction", "Organization"], ["lore", "Lore"]] as const).map(([kind, label]) =>
                <button key={kind} className="button small home-add" onClick={() => onNew(kind, !campaign)}>{icon(kind)} {label}</button>)}
            </div>}
          </div>}
        {main.map(block)}
      </div>
      {side.length > 0 && <aside className="wiki-home-side">{side.map(block)}</aside>}
    </div>
  </section>;
}

/** Every page from A to Z, under its type. */
function PageIndex({ list, labels, onOpen }: { list: Entry[]; labels: Record<Kind, string>; onOpen: (id: string) => void }) {
  if (!list.length) return <p className="home-quiet">Pages you write show up here, from A to Z.</p>;
  const groups = new Map<Kind, Entry[]>();
  for (const e of [...list].sort((a, b) => a.title.localeCompare(b.title))) groups.set(e.kind, [...groups.get(e.kind) ?? [], e]);
  return <div className="wiki-index">{[...groups].sort((a, b) => labels[a[0]].localeCompare(labels[b[0]])).map(([kind, items]) => <div key={kind} className="wiki-index-group">
    <h3>{labels[kind]} <small>{items.length}</small></h3>
    <ul>{items.map(e => <li key={e.id}><button className="wiki-link" onClick={() => onOpen(e.id)}>{e.title}</button></li>)}</ul>
  </div>)}</div>;
}

/** Add to page: what else the main page shows, ticked on or off and moved up or down. */
function AddToPage({ home, campaign, onHome }: { home: WikiHome; campaign: boolean; onHome: (home: WikiHome) => void }) {
  const [open, setOpen] = useState(false), box = usePopover(open, setOpen);
  const choices = wikiHomeChoices(campaign);
  const shown = home.blocks, hidden = choices.filter(b => !shown.includes(b));
  return <div className="wiki-home-add" ref={box}>
    <button className="wiki-home-tab" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}><LayoutGrid size={14} aria-hidden="true" /> Add to page</button>
    {open && <div className="wiki-home-pop" role="dialog" aria-label="What the main page shows">
      <p className="home-pop-hint">The main page is your article. Add anything else it should show.</p>
      {shown.length > 0 && <ol className="wiki-home-choices">{shown.map((b, i) => <li key={b} className="on">
        <label><input type="checkbox" checked onChange={() => onHome(toggleBlock(home, b, false))} /><span><strong>{wikiHomeInfo[b].label}</strong><small>{wikiHomeInfo[b].side ? "Beside the article" : "Under the article"}</small></span></label>
        <button className="sb-arrow" aria-label={`Move ${wikiHomeInfo[b].label} up`} disabled={i === 0} onClick={() => onHome(moveBlock(home, b, -1))}><ArrowUp size={13} /></button>
        <button className="sb-arrow" aria-label={`Move ${wikiHomeInfo[b].label} down`} disabled={i === shown.length - 1} onClick={() => onHome(moveBlock(home, b, 1))}><ArrowDown size={13} /></button>
      </li>)}</ol>}
      {hidden.length > 0 && <ul className="wiki-home-choices">{hidden.map(b => <li key={b}>
        <label><input type="checkbox" checked={false} onChange={() => onHome(toggleBlock(home, b, true))} /><span><strong>{wikiHomeInfo[b].label}</strong><small>{wikiHomeInfo[b].about}</small></span></label>
      </li>)}</ul>}
    </div>}
  </div>;
}

/** The campaign's name over its banner picture, with the GM's Banner and details buttons. */
function Hero({ world, campaign, linkedWorlds, gm, onEdit, onUnlink, setLook }: {
  world: World; campaign: Campaign | null; linkedWorlds: World[]; gm: boolean; onEdit: () => void; onUnlink: (id: string) => void; setLook: (look: Look | undefined) => void;
}) {
  const look = campaign?.look, banner = look?.banner;
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [dropping, setDropping] = useState(false);
  // Reposition: the hero itself becomes the frame. Drag the picture, zoom it, then Save or Cancel.
  const [framing, setFraming] = useState<NonNullable<Look["banner"]> | null>(null);
  const hero = useHeroPicture(look, undefined, framing), drag = useBannerDrag(framing, hero.box, setFraming);
  const heroEl = useRef<HTMLDivElement | null>(null), heroRef = hero.ref;
  const setHeroEl = useCallback((el: HTMLDivElement | null) => { heroEl.current = el; heroRef(el); }, [heroRef]);
  useEffect(() => { if (framing) heroEl.current?.focus({ preventScroll: true }); }, [framing !== null]); // eslint-disable-line react-hooks/exhaustive-deps -- focus once, when Reposition starts
  const box = usePopover(open, setOpen), file = useRef<HTMLInputElement>(null);
  const canBanner = gm && !!campaign;
  const set = (next: Look["banner"]) => { const l: Look = { ...look, banner: next }; if (!next) delete l.banner; setLook(Object.keys(l).length ? l : undefined); };
  async function upload(f: File) {
    if (!PICTURE_TYPES.includes(f.type)) { setError("Choose a PNG, JPEG or WebP picture."); setOpen(true); return; }
    setBusy(true); setError("");
    try { const image = await uploadMapImage(f); set({ imageId: image.imageId, width: image.imageWidth, height: image.imageHeight, y: .5 }); }
    catch (e) { setError(e instanceof Error ? e.message : "The picture could not be uploaded."); setOpen(true); }
    finally { setBusy(false); }
  }
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const drop = canBanner ? {
    onDragOver: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDropping(true); },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); },
    onDrop: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); setDropping(false); const f = e.dataTransfer.files[0]; if (f) void upload(f); },
  } : {};

  const stopFraming = () => setFraming(null);
  const saveFraming = () => { if (framing) set(cleanFraming(framing)); setFraming(null); };
  const centred = framing && cleanFraming({ ...framing, x: .5, y: .5, zoom: 1 });
  const framingKeys = framing ? {
    tabIndex: 0, role: "application", "aria-label": "Banner picture: drag to move it, or use the arrow keys; + and − zoom. Enter saves, Escape cancels.",
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape") { e.preventDefault(); stopFraming(); }
      else if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); saveFraming(); }
      else drag.handlers.onKeyDown?.(e);
    },
  } : {};

  return <div className="home-hero-wrap" ref={box}>
    <div ref={setHeroEl} className={`dashboard-intro home-hero ${hero.className}${dropping ? " is-dropping" : ""}${framing ? " is-framing" : ""}${drag.dragging ? " is-dragging" : ""}`} style={hero.style}
      {...(framing ? { ...drag.handlers, ...framingKeys } : drop)}>
      <div className="home-hero-text">
        <span className="eyebrow">{campaign ? world.name : "World"}</span>
        <h1>{campaign?.name ?? world.name}</h1>
        {(campaign?.description ?? world.description) && <p className="subtitle">{campaign?.description ?? world.description}</p>}
        {campaign && linkedWorlds.length > 0 && <p className="linked-worlds"><span>Also uses lore from:</span> {linkedWorlds.map(w => <span className="chip" key={w.id}>{w.name}<button aria-label={`Stop using lore from ${w.name}`} title="Stop showing this lore here" onClick={() => onUnlink(w.id)}>×</button></span>)}</p>}
      </div>
      {framing && <>
        <span className="home-frame-hint" aria-hidden="true"><Move size={14} /> Drag the picture to move it</span>
      </>}
      {gm && !framing && <div className="home-hero-actions">
        {canBanner && <button className="icon-button hero-action hero-banner-button" aria-expanded={open} aria-haspopup="dialog" aria-label={banner ? "Banner picture" : "Add a banner picture"} title={banner ? "Change the banner picture" : "Add a banner picture"} onClick={() => setOpen(!open)}><ImagePlus size={17} /><span>{busy ? "Uploading…" : banner ? "Banner" : "Add banner"}</span></button>}
        <button className="icon-button hero-action" title="Edit name and description" aria-label="Edit name and description" onClick={onEdit}><Settings size={17} /></button>
      </div>}
      {dropping && <span className="home-hero-drop" aria-hidden="true">Drop to use as the banner</span>}
    </div>
    {framing && <div className="home-frame-bar" role="group" aria-label="Reposition the banner">
        <BannerZoom banner={framing} onChange={setFraming} className="home-frame-zoom" />
        <button type="button" className="hero-action home-frame-reset" title="Centre the picture with no zoom" disabled={JSON.stringify(cleanFraming(framing)) === JSON.stringify(centred)} onClick={() => centred && setFraming(centred)}><RotateCcw size={14} aria-hidden="true" /><span>Reset</span></button>
        <button type="button" className="hero-action" onClick={stopFraming}>Cancel</button>
        <button type="button" className="hero-action home-frame-save" onClick={saveFraming}><Check size={15} aria-hidden="true" />Save position</button>
      </div>}
    {open && canBanner && <div className="home-banner-pop" role="dialog" aria-label="Banner picture">
      {banner ? <>
        <p className="home-pop-hint">Drag the picture right in the banner to choose what stays in view, and zoom in to show less of it.</p>
        <button type="button" className="button small primary home-reposition" onClick={() => { setOpen(false); setFraming(banner); }}><Move size={14} aria-hidden="true" /> Reposition and zoom</button>
        <div className="button-row"><button className="button small" disabled={busy} onClick={() => file.current?.click()}><ImagePlus size={14} /> {busy ? "Uploading…" : "Replace"}</button><button className="button small" onClick={() => { set(undefined); setOpen(false); }}><Trash2 size={14} /> Remove</button></div>
      </> : <button type="button" className="look-banner-empty home-banner-empty" disabled={busy} onClick={() => file.current?.click()}><ImagePlus size={20} /><span><strong>{busy ? "Uploading…" : "Upload a picture"}</strong><small>Wide pictures work best. PNG, JPEG or WebP up to 8 MB. You can also drop one on the banner.</small></span></button>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="home-pop-hint home-pop-foot"><span>The same banner shows on the dashboard, the player site and the forum.</span>
        <button type="button" className="text-button" data-opens-admin-cp onClick={() => { setOpen(false); openThemeEditor(); }}><Palette size={13} /> Theme in the Admin CP</button></p>
    </div>}
    <input ref={file} type="file" accept={PICTURE_TYPES.join(",")} hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
  </div>;
}
