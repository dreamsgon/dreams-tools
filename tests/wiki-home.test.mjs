import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceSchema,demoWorkspace,importCopy,emptyWorkspace} from '../lib/encyclopedia/world-model.ts';
import {wikiHomeOf,wikiHomeChoices,toggleBlock,moveBlock,wikiHomeToSave,mainPageOf,remapWikiHome,wikiHomeSchema} from '../lib/encyclopedia/wiki-home.ts';

const now=new Date().toISOString();
function withHome(){
  const s=demoWorkspace(),c=s.campaigns[0];
  const page={id:'main-page',worldId:c.worldId,campaignId:c.id,parentId:null,title:'Main page',kind:'page',body:'# About\nHello [[Somewhere]].',updatedAt:now};
  return {...s,entries:[...s.entries,page],campaigns:s.campaigns.map(x=>x.id===c.id?{...x,wikiHome:{page:'main-page',blocks:['facts','recent']}}:x)};
}

test('a campaign or world without a main page setting shows the article and nothing else', () => {
  assert.deepEqual(wikiHomeOf(undefined,true),{blocks:[]});
  assert.deepEqual(wikiHomeOf(undefined,false),{blocks:[]});
  assert.equal(wikiHomeToSave(wikiHomeOf(undefined,true)),undefined);
});

test('campaign and world main pages offer their own parts', () => {
  assert.ok(wikiHomeChoices(true).includes('quests')&&wikiHomeChoices(true).includes('lore'));
  assert.ok(!wikiHomeChoices(true).includes('campaigns'));
  assert.ok(wikiHomeChoices(false).includes('campaigns'));
  assert.ok(!wikiHomeChoices(false).includes('quests'));
  // A part that doesn't belong (a campaign's quests on a world's page) is left out.
  assert.deepEqual(wikiHomeOf({blocks:['quests','recent']},false).blocks,['recent']);
});

test('parts are added at the end, removed, and moved', () => {
  let h=wikiHomeOf(undefined,true);
  h=toggleBlock(h,'recent',true);h=toggleBlock(h,'facts',true);h=toggleBlock(h,'quests',true);
  assert.deepEqual(h.blocks,['recent','facts','quests']);
  h=moveBlock(h,'quests',-1);assert.deepEqual(h.blocks,['recent','quests','facts']);
  assert.deepEqual(moveBlock(h,'recent',-1),h,'the first part stays first');
  assert.deepEqual(moveBlock(h,'facts',1),h,'the last part stays last');
  h=toggleBlock(h,'recent',false);assert.deepEqual(h.blocks,['quests','facts']);
  assert.deepEqual(toggleBlock(h,'facts',true).blocks,['quests','facts'],'adding a shown part again keeps it once');
  assert.deepEqual(wikiHomeToSave(h),h);
});

test('a main page setting is saved and checked with the campaign and the world', () => {
  const s=withHome();
  assert.equal(workspaceSchema.safeParse(s).success,true);
  const w={...s,worlds:s.worlds.map((x,i)=>i===0?{...x,wikiHome:{blocks:['campaigns','index']}}:x)};
  assert.equal(workspaceSchema.safeParse(w).success,true);
  assert.equal(wikiHomeSchema.safeParse({blocks:['recent','recent']}).success,false,'each part once');
  assert.equal(wikiHomeSchema.safeParse({blocks:['shop']}).success,false,'only known parts');
  assert.equal(wikiHomeSchema.safeParse({page:'../x',blocks:[]}).success,false,'a page id, not a path');
  // An older save without it still opens.
  assert.equal(workspaceSchema.safeParse(demoWorkspace()).success,true);
});

test('the main page article is its own page in the campaign, or none when that page is gone', () => {
  const s=withHome(),c=s.campaigns[0];
  assert.equal(mainPageOf(c.wikiHome,s.entries,c.worldId,c.id)?.title,'Main page');
  assert.equal(mainPageOf(c.wikiHome,s.entries.filter(e=>e.id!=='main-page'),c.worldId,c.id),undefined);
  // A page from another campaign (or the world's lore) is never this campaign's main page.
  assert.equal(mainPageOf(c.wikiHome,s.entries,c.worldId,null),undefined);
  assert.equal(mainPageOf(undefined,s.entries,c.worldId,c.id),undefined);
});

test('an imported copy points its main page at the copied page', () => {
  const s=withHome();
  const copy=importCopy(emptyWorkspace(),s),c=copy.campaigns.find(x=>x.wikiHome);
  assert.ok(c);
  assert.notEqual(c.wikiHome.page,'main-page');
  const page=copy.entries.find(e=>e.id===c.wikiHome.page);
  assert.equal(page?.title,'Main page');
  assert.equal(page?.campaignId,c.id);
  assert.deepEqual(c.wikiHome.blocks,['facts','recent']);
  assert.deepEqual(remapWikiHome({page:'gone',blocks:['index']},new Map()),{blocks:['index']});
});
