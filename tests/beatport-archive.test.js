import {test} from "node:test";
import assert from "node:assert/strict";
import {lookupArchive, applyArchive} from "../src/genre-offline.js";
import {autoConfirmGenreTracks, confirmGenreTracks} from "../src/genre-batch.js";
import {canApplyOnlineGenre, findGenreLearningMatch} from "../src/genre-learning.js";

const match = {genre:"House", secondary:"Acid House", trackId:42};
test("archive stays provisional, protected choices survive", () => {
  for (const genreOrigin of ["manual", "accepted", "embedded"]) {
    const track = {genreOrigin, genre:"Tech House"};
    assert.equal(applyArchive(track, match),false);
    assert.equal(track.genre,"Tech House");
  }
  const track = {genreResult:{confidence:"high",profile:{House:0.8}},audioFingerprint:"a".repeat(64)};
  assert.equal(applyArchive(track,match),true);
  assert.equal(track.genreSecondary,"Acid House");
  assert.equal(autoConfirmGenreTracks([track]).acceptedCount,0);
  assert.equal(canApplyOnlineGenre(track,"low"),false);
  assert.equal(canApplyOnlineGenre(track,"high",false,["local"]),false);
  assert.equal(canApplyOnlineGenre(track,"high",false,["beatport"]),true);
  const {examples} = confirmGenreTracks([track]);
  assert.equal(examples.length,1);
  assert.equal(findGenreLearningMatch(null,track.audioFingerprint,examples).primary,"House");
  assert.equal(canApplyOnlineGenre(track,"high"),false);
});

test("lookup keeps personal and author matches, sends no audio",async t=>{
  const original = globalThis.location;
  globalThis.location={hostname:"127.0.0.1"};
  t.after(()=>{globalThis.location=original;});
  const request=t.mock.method(globalThis,"fetch",async (url,opts)=>{
    assert.equal(url,"/api/genre-archive");
    assert.deepEqual(JSON.parse(opts.body),{title:"Colours",artist:"Artist",duration:220});
    return {ok:true,json:async()=>({match})};
  });
  const track={title:"Colours",artist:"Artist",audioFingerprint:"secret"};
  for(const result of [{learningMatch:{type:"exact"}},{offlineV2:{reference:{genre:"Tech House"}}}])
    assert.equal(await lookupArchive(track,result,220),null);
  assert.equal(request.mock.callCount(),0);
  assert.deepEqual(await lookupArchive(track,{},220),match);
  request.mock.mockImplementation(async()=>{throw new Error("absent")});
  assert.equal(await lookupArchive(track,{},220),null);
});
