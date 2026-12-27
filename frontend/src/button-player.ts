// The bundled sample is 78 ms long. Leave a little space even at the lowest pitch.
const minInterval = 100;

export function createButtonPlayer(url: string) {
  let context: AudioContext | undefined;
  let sample: Promise<AudioBuffer> | undefined;
  let lastPress = -Infinity;
  let current: AudioBufferSourceNode | undefined;

  function stop() {
    lastPress = -Infinity;
    current?.stop();
    current = undefined;
  }

  async function play(primary = false) {
    const press = performance.now();
    if (press - lastPress < minInterval) return;
    lastPress = press;
    try {
      const ctx = context ??= new AudioContext({ latencyHint: 'interactive' });
      if (ctx.state !== 'running') await ctx.resume();
      sample ??= fetch(url).then(r => r.arrayBuffer()).then(bytes => ctx.decodeAudioData(bytes));
      const buffer = await sample;
      // A slow unlock or decode should never replay stale clicks after muting.
      if (press !== lastPress || performance.now() - press >= minInterval) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = primary ? 0.92 : 1.04;
      source.connect(ctx.destination);
      source.start();
      current = source;
    } catch {
      // Audio may be unavailable or blocked. Keep all controls usable.
      sample = undefined;
    }
  }

  return { play, stop };
}
