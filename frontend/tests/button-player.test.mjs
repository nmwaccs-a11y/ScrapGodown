import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createButtonPlayer } from '../src/button-player.ts';

const tap = readFileSync(new URL('../src/button-tap.wav', import.meta.url));
const url = 'data:audio/wav;base64,' + tap.toString('base64');

test('rapid presses play once and the decoded buffer is reused', async t => {
  const rates = [];
  let decoded = 0;
  let stopped = 0;
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  globalThis.AudioContext = class {
    state = 'running';
    async decodeAudioData(bytes) {
      decoded++;
      assert.deepEqual(Buffer.from(bytes), tap);
      return {};
    }
    createBufferSource() {
      return {
        playbackRate: {}, connect() {},
        start() { rates.push(this.playbackRate.value); },
        stop() { stopped++; }
      };
    }
  };
  t.after(() => { delete globalThis.AudioContext; });
  const player = createButtonPlayer(url);
  await player.play();
  now += 40;
  await player.play();
  assert.equal(rates.length, 1);
  now += 80;
  await player.play(true);
  assert.equal(rates.length, 2);
  assert.ok(rates[1] < rates[0]);
  assert.equal(decoded, 1);
  player.stop();
  assert.equal(stopped, 1);
});

test('muting during browser audio unlock cancels the pending sound', async t => {
  let started = false;
  const unlock = Promise.withResolvers();
  globalThis.AudioContext = class {
    state = 'suspended';
    resume() { return unlock.promise; }
    async decodeAudioData() { return {}; }
    createBufferSource() {
      return { playbackRate: {}, connect() {}, start() { started = true; } };
    }
  };
  t.after(() => { delete globalThis.AudioContext; });
  const player = createButtonPlayer(url);
  const pending = player.play();
  player.stop();
  unlock.resolve();
  await pending;
  assert.equal(started, false);
});

test('unsupported audio does not interrupt a button action', async () => {
  await assert.doesNotReject(createButtonPlayer(url).play());
});
