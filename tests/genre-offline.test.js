import {test} from "node:test";
import assert from "node:assert/strict";
import {combineGenreRanks, describeProfile, enrichBrowserResult} from "../src/genre-offline.js";
const top = [{genre:"Organic House",score:.5},{genre:"Afro House",score:.3}];

test("exact Beatport match preserves the parent and subgenre",()=>{
  const reference={source:"Beatport",genre:"Melodic House & Techno",secondary:"Melodic House"};
  const r={top:[],offlineV2:{top,reference}};
  combineGenreRanks(r,null);
  assert.equal(r.top[0].genre,reference.genre);
  assert.equal(r.secondaryGenre,reference.secondary);
});

test("keeps rare CLAP styles and counts real window votes",()=>{
  const r={top:[{genre:"Breakbeat",score:.4}],offlineV2:{top,agreement:.625,windows:8,confidence:"low"}};
  combineGenreRanks(r,{top:[{genre:"afro house",score:.8}]});
  assert.equal(r.top.length,3);
  assert.equal(r.top.at(-1).genre,"Breakbeat");
  assert.equal(r.agreement,.625);
  assert.equal(r.confidence,"low");
});
test("catalogue match is distinct from sound prediction",()=>{
  const r={top:[],offlineV2:{top,reference:{genre:"Tech House",secondary:""},secondaryGenre:"Funky House"}};
  combineGenreRanks(r,null);
  assert.equal(r.top[0].genre,"Tech House");
  assert.equal(r.offlineV2.top[0].genre,"Organic House");
  assert.equal(r.secondaryGenre,"");
});
test("no model and no local server are safe",async()=>{
  const r={top};
  await enrichBrowserResult(r,new Float32Array(4),11025);
  combineGenreRanks(r,null);
  assert.deepEqual(r,{top});
  assert.equal(describeProfile(null),"");
});
