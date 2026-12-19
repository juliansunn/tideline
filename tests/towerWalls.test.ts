import { expect, test } from 'vitest';
import { smoothWallNormals } from '../src/sim/geom';
import { PbfWriter } from 'pbf';
import { buildTile, GROUND_N } from '../src/sim/detailBuild';

test('shallow joins share a normal at both ends of the seam, hard corners stay sharp', () => {
  const normals = new Float32Array([0, 20, 90, 180, 340].flatMap(degrees => {
    const a = degrees * Math.PI/180;
    return Array(4).fill([Math.cos(a), 0, Math.sin(a)]).flat();
  }));
  smoothWallNormals(normals, 0, 20);
  for (const v of [1,2,4,7]) expect(normals[3*v+2]).toBeCloseTo(Math.sin(Math.PI/18));
  expect(normals[2]).toBeCloseTo(-Math.sin(Math.PI/18));
  expect(normals[3*8+2]).toBeCloseTo(1);
  expect(normals[3*5+2]).toBeCloseTo(Math.sin(Math.PI/9));
});

test('stacked setbacks share terrain height, anchor and fade on a hillside', () => {
  function tile(parent: boolean) {
    const tile = new PbfWriter();
    function layer(name: string, features: [number,number,Record<string,string|number|boolean>][]) {
      tile.writeMessage(3, (_, l) => {
        l.writeVarintField(15, 2);
        l.writeStringField(1, name);
        let key = 0;
        for (const [start,width,tags] of features) {
          const pairs: number[] = [];
          for (const [k,v] of Object.entries(tags)) {
            l.writeStringField(3,k);
            l.writeMessage(4, (_, value) => {
              if (typeof v === 'string') value.writeStringField(1,v);
              else value.writeVarintField(typeof v === 'boolean' ? 7 : 5, Number(v));
            },null);
            pairs.push(key,key++);
          }
          l.writeMessage(2, (_, f) => {
            f.writePackedVarint(2,pairs);
            f.writeVarintField(3,3);
            const d = width*2;
            f.writePackedVarint(4,[9,start*2,start*2,26,d,0,0,d,d-1,0,15]);
          },null);
        }
      },null);
    }
    if (parent) {
      layer('building', [[100,100,{id:'tower',height:100,has_parts:true,'@geometry_source':'OpenStreetMap'}]]);
      layer('building_part', [[100,100,{building_id:'tower',height:30}], [130,40,{building_id:'tower',height:100,min_height:30}]]);
    } else layer('building', [[100,100,{render_height:30}], [130,40,{render_height:100,render_min_height:30}]]);
    return tile.finish().slice().buffer;
  }
  const ground = Float32Array.from({length:GROUND_N**2},(_,i) => 10 + i%GROUND_N);
  const b = buildTile({x:2623,y:6345,osm:tile(false),overture:tile(true),ground,
    withTrees:false,cover:null,sx:89000,sy:111000,exag:1,roofDetail:false}).buildings!;
  expect(b.position.length/3).toBe(44);
  expect(new Set(b.aGround).size).toBe(1);
  expect(new Set(b.aSize).size).toBe(1);
  expect(b.aAnchor.slice(0,2)).toEqual(b.aAnchor.slice(44,46));
});
