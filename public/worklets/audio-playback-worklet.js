class AudioPlaybackWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = [];
    this.port.onmessage = (e) => {
      // e.data is expected to be a Float32Array containing PCM audio
      this.buffer.push(...e.data);
    };
  }

  process(inputs, outputs, parameters) {
    const output = outputs[0];
    const channel = output[0]; // use mono channel

    for (let i = 0; i < channel.length; i++) {
      if (this.buffer.length > 0) {
        channel[i] = this.buffer.shift();
      } else {
        channel[i] = 0;
      }
    }
    return true;
  }
}

registerProcessor("audio-playback-worklet", AudioPlaybackWorklet);
