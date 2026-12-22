import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindLocalImageLoad } from '../src/renderer/lib/localImageLoad.js';

class FakeImage extends EventTarget {
  constructor() {
    super();
    this.dataset = {};
    this.isConnected = true;
    this.src = '';
  }
}

test('bindLocalImageLoad marks loaded only after the load event and clears on error', () => {
  const image = new FakeImage();
  let loads = 0;
  let errors = 0;
  bindLocalImageLoad(image, 'data:image/png;base64,AAAA', {
    onLoad: () => {
      loads += 1;
    },
    onError: () => {
      errors += 1;
    },
  });
  assert.equal(image.src, 'data:image/png;base64,AAAA');
  assert.equal(image.dataset.loaded, undefined);
  image.dispatchEvent(new Event('load'));
  assert.equal(image.dataset.loaded, 'true');
  assert.equal(loads, 1);
  assert.equal(errors, 0);
  image.dispatchEvent(new Event('error'));
  assert.equal(errors, 0);

  const broken = new FakeImage();
  let brokenErrors = 0;
  bindLocalImageLoad(broken, 'data:image/png;base64,BBBB', {
    onLoad: () => assert.fail('broken image must not report loaded'),
    onError: () => {
      brokenErrors += 1;
    },
  });
  broken.dispatchEvent(new Event('error'));
  assert.equal(brokenErrors, 1);
  assert.equal(broken.dataset.loaded, undefined);
  broken.dispatchEvent(new Event('load'));
  assert.equal(broken.dataset.loaded, undefined);
});

test('bindLocalImageLoad ignores events after the node is inactive or disconnected', () => {
  let active = true;
  const image = new FakeImage();
  bindLocalImageLoad(image, 'data:image/png;base64,CCCC', {
    isActive: () => active,
    onLoad: () => assert.fail('inactive load must be ignored'),
  });
  active = false;
  image.dispatchEvent(new Event('load'));
  assert.equal(image.dataset.loaded, undefined);

  const detached = new FakeImage();
  detached.isConnected = false;
  bindLocalImageLoad(detached, 'data:image/png;base64,DDDD', {
    onLoad: () => assert.fail('disconnected load must be ignored'),
  });
  detached.dispatchEvent(new Event('load'));
  assert.equal(detached.dataset.loaded, undefined);
});
