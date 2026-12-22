export function startAudioDecodeService(): void {
  try {
    const channel = new BroadcastChannel('aiwb:audio');
    // Create one shared AudioContext for decode (reusable)
    let audioCtx: AudioContext | null = null;
    const getAudioCtx = () => {
      if (!audioCtx) audioCtx = new AudioContext();
      return audioCtx;
    };

    channel.onmessage = async (e: MessageEvent) => {
      const data = e.data;
      if (!data || data.type !== 'audio:decode') return;
      const { requestId, bytes, opts } = data;

      try {
        // bytes may arrive as Uint8Array or plain object; normalize
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        // decodeAudioData consumes the ArrayBuffer — pass a slice to be safe
        const arrayBuf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
        const decoded = await getAudioCtx().decodeAudioData(arrayBuf as ArrayBuffer);

        const targetRate = (opts && typeof opts.sampleRate === 'number') ? opts.sampleRate : 16000;
        const duration = decoded.duration;
        const length = Math.max(1, Math.ceil(duration * targetRate));

        // OfflineAudioContext(1, length, targetRate) downmixes multi-channel to mono
        // automatically when we connect a multi-channel source to a mono destination.
        const offline = new OfflineAudioContext(1, length, targetRate);
        const src = offline.createBufferSource();
        src.buffer = decoded;
        src.connect(offline.destination);
        src.start(0);
        const rendered = await offline.startRendering();
        const samples = rendered.getChannelData(0);  // Float32Array

        channel.postMessage({
          type: 'audio:decode:result',
          requestId,
          samples,
          sampleRate: targetRate,
          durationSec: duration,
        });
      } catch (err) {
        channel.postMessage({
          type: 'audio:decode:error',
          requestId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
  } catch (e) {
    console.error('audio-decode-service start failed:', e);
  }
}