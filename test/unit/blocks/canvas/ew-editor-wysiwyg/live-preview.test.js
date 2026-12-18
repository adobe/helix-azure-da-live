import { expect } from '@esm-bundle/chai';
import sinon from 'sinon';
import { connectLivePreview } from '../../../../../blocks/canvas/ew-editor-wysiwyg/utils/live-preview.js';

describe('canvas DA live-preview channel', () => {
  let channels;
  let iframe;
  let bridge;
  let onReady;
  let onError;
  let clock;

  beforeEach(() => {
    channels = [];
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    sinon.stub(window, 'MessageChannel').callsFake(function FakeChannel() {
      const port = () => ({ postMessage: sinon.spy(), close: sinon.spy() });
      this.port1 = port();
      this.port2 = port();
      channels.push(this);
    });
    iframe = {
      src: 'https://preview.example/page?dapreview=on',
      contentWindow: { postMessage: sinon.spy() },
    };
    onReady = sinon.spy();
    onError = sinon.spy();
    bridge = connectLivePreview({ iframe, body: '<body>Initial</body>', onReady, onError });
  });

  afterEach(() => {
    bridge.dispose();
    sinon.restore();
  });

  const receive = (channel, data) => channel.port1.onmessage({ data });

  it('pins the handshake to the iframe origin and waits for readiness before sending HTML', () => {
    const channel = channels[0];
    expect(iframe.contentWindow.postMessage.firstCall.args).to.deep.equal([
      { ready: true }, 'https://preview.example', [channel.port2],
    ]);
    expect(channel.port1.postMessage.called).to.be.false;
    receive(channel, { ready: true });
    expect(bridge.ready).to.be.true;
    expect(onReady.calledOnce).to.be.true;
    expect(channel.port1.postMessage.firstCall.args).to.deep.equal([
      { set: 'body', body: '<body>Initial</body>' },
    ]);
  });

  it('coalesces updates and resolves flush only after the latest body is acknowledged', async () => {
    const channel = channels[0];
    receive(channel, { ready: true });
    bridge.update('<body>Superseded</body>');
    bridge.update('<body>Latest</body>');
    let finished = false;
    const flushed = bridge.flush().then(() => { finished = true; });
    receive(channel, { updated: true });
    await Promise.resolve();
    expect(finished).to.be.false;
    expect(channel.port1.postMessage.secondCall.args).to.deep.equal([
      { set: 'body', body: '<body>Latest</body>' },
    ]);
    receive(channel, { updated: true });
    await flushed;
    expect(finished).to.be.true;
    expect(channel.port1.postMessage.callCount).to.equal(2);
  });

  it('does not re-render an unchanged snapshot or accept a non-boolean ready message', async () => {
    const channel = channels[0];
    receive(channel, { ready: 1 });
    expect(bridge.ready).to.be.false;
    receive(channel, { ready: true });
    receive(channel, { updated: true });
    bridge.update('<body>Initial</body>');
    bridge.update('');
    await bridge.flush();
    expect(channel.port1.postMessage.calledOnce).to.be.true;
  });

  it('closes abandoned channels and reports a missing bridge instead of waiting indefinitely', async () => {
    const failure = bridge.flush().catch((error) => error);
    await clock.tickAsync(10000);
    expect((await failure).message).to.include('did not connect');
    expect(onError.calledOnce).to.be.true;
    expect(bridge.ready).to.be.false;
    expect(channels.every(({ port1 }) => port1.close.calledOnce)).to.be.true;
  });

  it('fails a stalled render and rejects pending work on disposal', async () => {
    receive(channels[0], { ready: true });
    const failure = bridge.flush().catch((error) => error);
    await clock.tickAsync(30000);
    expect((await failure).message).to.include('did not acknowledge');
    expect(onError.calledOnce).to.be.true;
    expect(bridge.ready).to.be.false;
    const disposed = connectLivePreview({ iframe, onReady, onError });
    const pending = disposed.flush().catch((error) => error);
    disposed.dispose();
    expect((await pending).name).to.equal('AbortError');
  });

  it('fails closed if a connected preview never receives the current draft', async () => {
    bridge.dispose();
    bridge = connectLivePreview({ iframe, onReady, onError });
    receive(channels.at(-1), { ready: true });
    const failure = bridge.flush().catch((error) => error);
    await clock.tickAsync(30000);
    expect((await failure).message).to.include('did not receive the current draft');
    expect(bridge.ready).to.be.false;
  });

  it('does not expire an idle connected bridge before a draft is requested', async () => {
    bridge.dispose();
    bridge = connectLivePreview({ iframe, onReady, onError });
    const channel = channels.at(-1);
    receive(channel, { ready: true });
    await clock.tickAsync(60000);
    expect(bridge.ready).to.be.true;
    expect(onError.called).to.be.false;
    bridge.update('<body>Late draft</body>');
    const flushed = bridge.flush();
    receive(channel, { updated: true });
    await flushed;
    expect(channel.port1.postMessage.firstCall.args[0].body).to.equal('<body>Late draft</body>');
  });
});
