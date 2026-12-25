import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createWheelGesture,readTouchPull} from '../public/month-scroll.js';

const run=(gesture,events)=>events.map(([delta,time,edge=true])=>gesture({delta,time,atEdge:()=>edge})).filter(r=>r?.commit).map(r=>r.dir);

test('a wheel gesture that starts at the edge moves one month in its direction',()=>{
 assert.deepEqual(run(createWheelGesture(),[[60,1000],[60,1016],[60,1032]]),[1]);
 assert.deepEqual(run(createWheelGesture(),[[-60,1000],[-60,1016],[-60,1032]]),[-1]);
});
test('scrolling that only reaches the edge, and its momentum, never moves the month',()=>{
 const momentum=Array.from({length:60},(_,i)=>[80,1000+i*16,i>5]);
 assert.deepEqual(run(createWheelGesture(),momentum),[]);
});
test('a mouse wheel rolled notch by notch into the edge stays on the month until it rests',()=>{
 const gesture=createWheelGesture();
 assert.deepEqual(run(gesture,Array.from({length:12},(_,i)=>[100,1000+i*250,i>4])),[]);
 assert.deepEqual(run(gesture,[[100,4300],[100,4500]]),[1]);
});
test('one long flick moves one month, and the next flick moves another',()=>{
 const gesture=createWheelGesture();
 const flick=start=>Array.from({length:60},(_,i)=>[80,start+i*16]);
 assert.deepEqual(run(gesture,flick(1000)),[1]);
 assert.deepEqual(run(gesture,flick(2500)),[1]);
});
test('slow mouse wheel notches add up, but a forgotten notch does not',()=>{
 assert.deepEqual(run(createWheelGesture(),[[100,1000],[100,1400]]),[1]);
 assert.deepEqual(run(createWheelGesture(),[[100,1000],[100,3000]]),[]);
});
test('reversing direction starts over',()=>{
 assert.deepEqual(run(createWheelGesture(),[[100,1000],[-100,1050],[100,1100]]),[]);
});
test('a touch pull needs the matching edge, enough distance and a vertical movement',()=>{
 const bottom={1:true,'-1':false},top={1:false,'-1':true};
 assert.deepEqual(readTouchPull({dx:0,dy:-100,startEdges:bottom}),{dir:1,progress:1,ready:true});
 assert.equal(readTouchPull({dx:0,dy:100,startEdges:top}).dir,-1);
 assert.equal(readTouchPull({dx:0,dy:-50,startEdges:bottom}).ready,false);
 assert.equal(readTouchPull({dx:0,dy:-100,startEdges:top}),null);
 assert.equal(readTouchPull({dx:120,dy:-100,startEdges:bottom}),null);
 assert.equal(readTouchPull({dx:0,dy:-10,startEdges:bottom}),null);
});
