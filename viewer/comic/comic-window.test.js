import test from 'node:test';
import assert from 'node:assert/strict';
import {readingQueue, translationWindow} from './comic-window.js';

test('each turn adds one new page to the rolling five-page buffer',()=>{
  const advance=readingQueue(),cached=new Set();
  function missing(page){
    const next=advance(page-1,40).filter(i=>!cached.has(i));
    next.forEach(i=>cached.add(i));
    return next.map(i=>i+1);
  }
  assert.deepEqual(missing(1),[1,2,3,4,5,6]);
  assert.deepEqual(missing(2),[7]);
  assert.deepEqual(missing(3),[8]);
  assert.deepEqual(missing(3),[]);
  assert.deepEqual(missing(2),[]);
  assert.deepEqual(missing(3),[]);
  assert.deepEqual(missing(4),[9]);
});

test('jumps and reversals follow travel direction across repeated image loads',()=>{
  const advance=readingQueue();
  assert.deepEqual(advance(17,30),[17,18,19,20,21,22]);
  assert.deepEqual(advance(11,30),[11,10,9,8,7,6]);
  assert.deepEqual(advance(11,30),[11,10,9,8,7,6]);
  assert.deepEqual(advance(2,30),[2,1,0]);
  assert.deepEqual(advance(29,30),[29]);
});

test('both visible pages precede the next five in either direction',()=>{
  const advance=readingQueue();
  assert.deepEqual(advance(10,20,2),[10,11,12,13,14,15,16]);
  assert.deepEqual(advance(8,20,2),[8,9,7,6,5,4,3]);
  assert.deepEqual(advance(0,20,2),[0,1]);
});

test('read ahead follows the current page, capped by the comic length',()=>{
  assert.deepEqual(translationWindow(0,50),[0,1,2,3,4,5]);
  assert.deepEqual(translationWindow(1,50),[1,2,3,4,5,6]);
  assert.deepEqual(translationWindow(48,50),[48,49]);
});
