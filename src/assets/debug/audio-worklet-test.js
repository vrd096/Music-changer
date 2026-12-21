class MusicPitchChangerDebugTestProcessor extends AudioWorkletProcessor {
  process(inputs, outputs, parameters) {
    return true;
  }
}

registerProcessor('mpc_debug_test', MusicPitchChangerDebugTestProcessor);
