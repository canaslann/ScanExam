import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {prepareServerPaper} from '../lib/paper-preparation.ts';
import {readLocalPaper} from '../lib/local-reader.ts';
import {SharedSessionStore} from '../lib/shared-session.ts';
import {randomUUID} from 'node:crypto';

test('camera, gallery and PDF never submit an unrecognized template to OCR', async t => {
  const image = await sharp({ create: { width: 800, height: 1400, channels: 3, background: 'white' } }).jpeg().toBuffer();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error('Unexpected OCR'); };
  for (const pdf of [false, true]) {
    const paper = await prepareServerPaper(image, 5, true, true, pdf);
    for (const mode of ['single', 'double']) {
      await assert.rejects(readLocalPaper(paper.image, mode, new AbortController().signal, 5, paper), { status: 422 });
    }
  }
  assert.equal(calls, 0);
});

test('capture source persists on each row and defaults safely for older clients',()=>{
  const store=new SharedSessionStore(':memory:');
  try {
    const capture=(source)=>store.mutate({action:'capture',opId:randomUUID(),examId:store.snapshot().examId,id:randomUUID(),mode:'single',source},new Uint8Array([1]));
    capture('gallery');capture('camera');const s=capture(undefined);
    assert.deepEqual(s.session.rows.map(r=>r.captureSource),['gallery','camera','camera']);
    assert.throws(()=>capture('unknown'),e=>e.status===400);
  } finally {store.close();}
});
