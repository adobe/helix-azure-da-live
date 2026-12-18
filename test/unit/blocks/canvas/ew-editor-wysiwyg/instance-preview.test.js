import { expect } from '@esm-bundle/chai';
import sinon from 'sinon';
import { setNx } from '../../../../../scripts/utils.js';
import { canvasBus } from '../../../../../blocks/canvas/utils/canvas-bus.js';

setNx('/test/fixtures/nx', { hostname: 'example.com' });
await import('../../../../../blocks/canvas/ew-editor-wysiwyg/ew-editor-wysiwyg.js');

describe('instance canvas Layout preview', () => {
  let el;

  beforeEach(() => {
    el = document.createElement('ew-editor-wysiwyg');
    el.ctx = { org: 'org', repo: 'site', path: 'org/site/page' };
  });

  afterEach(() => {
    el.remove();
    sinon.restore();
  });

  it('uses the existing opt-in DA bridge only in instance mode and leaves Quick Edit unchanged otherwise', () => {
    el._cookieReady = true;
    expect(new URL(el._iframeSrc).searchParams.get('quick-edit')).to.equal('on');
    el._livePreview = true;
    const url = new URL(el._iframeSrc);
    expect(url.searchParams.get('dapreview')).to.equal('on');
    expect(url.searchParams.get('martech')).to.equal('off');
    expect(url.searchParams.has('quick-edit')).to.be.false;
  });

  it('forwards only the current document snapshot to the bridge', () => {
    document.body.append(el);
    const update = sinon.spy();
    el._livePreviewBridge = { update, dispose: () => {} };
    canvasBus.editorPreviewState.emit({ path: 'org/site/other', body: 'Other document' });
    expect(update.called).to.be.false;
    canvasBus.editorPreviewState.emit({ path: 'org/site/page', body: '<body>Current draft</body>' });
    expect(update.calledOnceWithExactly('<body>Current draft</body>')).to.be.true;
  });

  it('retains the matching replayed draft when the canvas assigns context after mounting', async () => {
    const { ctx } = el;
    el.ctx = undefined;
    canvasBus.editorPreviewState.emit({ path: ctx.path, body: '<body>Already loaded</body>' });
    document.body.append(el);
    el.ctx = ctx;
    await el.updateComplete;
    expect(el._previewBody).to.equal('<body>Already loaded</body>');
    el.ctx = { ...ctx, path: 'org/site/other' };
    await el.updateComplete;
    expect(el._previewBody).to.be.undefined;
  });

  it('blocks source writes until Layout is connected and waits for its render acknowledgement', async () => {
    document.body.append(el);
    el._livePreview = true;
    const bridge = { ready: false, flush: sinon.stub().resolves(), dispose: () => {} };
    el._livePreviewBridge = bridge;
    const callbacks = [];
    document.dispatchEvent(new CustomEvent('nx-instance-source-write', {
      detail: {
        org: 'org',
        site: 'site',
        path: '/page.html',
        register: (callback) => callbacks.push(callback),
      },
    }));
    expect(callbacks).to.have.length(1);
    expect(() => callbacks[0]()).to.throw('Wait for the Layout preview');
    bridge.ready = true;
    const lease = callbacks[0]();
    await lease.complete();
    await lease.settle();
    expect(bridge.flush.calledOnce).to.be.true;
    el.ctx = { ...el.ctx, path: 'org/site/other' };
    expect(() => lease.assertActive()).to.throw('Wait for the Layout preview');
  });
});
