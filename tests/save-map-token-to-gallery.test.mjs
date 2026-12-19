import test from 'node:test';
import assert from 'node:assert/strict';
import {initialWorkspace,newToken} from '../lib/model.ts';
import {saveMapTokenToGallery,filterGalleryTokens} from '../lib/token-gallery.ts';

test('a map token saved to the gallery becomes a saved token in its campaign and the map token is unmoved',()=>{
 const w=initialWorkspace();
 w.collections.push({id:'camp',name:'Avernus',kind:'campaign',parentId:null});
 const scene=w.scenes[0];
 const boss={...newToken('Goblin Boss'),x:140,y:210,groupId:'g1',attachedToId:'mount',conditionRounds:{stunned:2}};
 scene.tokens.push(boss);
 const copy=saveMapTokenToGallery(w,boss.id,'camp','saved-1');
 assert.equal(copy.id,'saved-1');
 assert.equal(copy.name,'Goblin Boss');
 assert.equal(copy.rosterRole,'library');
 assert.equal(copy.groupId,undefined);
 assert.equal(copy.attachedToId,null);
 assert.equal(copy.conditionRounds,undefined);
 assert.equal(w.libraryCampaigns['saved-1'],'camp');
 assert.deepEqual(filterGalleryTokens(w,{campaignId:'camp',scope:'campaign',side:'all',query:''}).map(t=>t.id),['saved-1']);
 const placed=scene.tokens.find(t=>t.id===boss.id);
 assert.equal(placed.x,140); assert.equal(placed.y,210); assert.equal(placed.groupId,'g1');
 assert.equal(placed.sourceLibraryId,'saved-1');
 // A copy, not the same object: editing the saved token leaves the map token alone.
 copy.name='Renamed'; assert.equal(placed.name,'Goblin Boss');
});

test('saving a token that is on no map does nothing',()=>{
 const w=initialWorkspace();
 assert.equal(saveMapTokenToGallery(w,'missing',null,'x'),null);
 assert.equal(w.tokenLibrary.length,0);
});
