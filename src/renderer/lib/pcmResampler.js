const TARGET_RATE = 16000;
const FIR_TAPS = 63;
const HISTORY_SIZE = 64;
const HISTORY_MASK = HISTORY_SIZE - 1;
const PHASES = 64;

const clamp = (sample) => (sample < -1 ? -1 : sample > 1 ? 1 : sample);

export class PcmResampler {
  constructor(sampleRate) {
    if (!(sampleRate > 0)) throw new Error('Invalid microphone sample rate.');
    this.phases = new Float32Array(sampleRate > TARGET_RATE ? (PHASES + 1) * HISTORY_SIZE : 0);
    this.history = new Float32Array(sampleRate > TARGET_RATE ? HISTORY_SIZE : 1);
    this.scratch = new Float32Array(256);
    this.position = 0;
    this.phase = sampleRate < TARGET_RATE ? 1 : 0;
    this.previous = 0;
    this.ratio = sampleRate / TARGET_RATE;
    this.passthrough = sampleRate === TARGET_RATE;
    if (!(sampleRate > TARGET_RATE)) return;
    const middle = (FIR_TAPS - 1) / 2;
    const cutoff = 7200 / sampleRate;
    for (let phase = 0; phase <= PHASES; phase++) {
      const row = phase * HISTORY_SIZE;
      let sum = 0;
      for (let tap = 0; tap < HISTORY_SIZE; tap++) {
        const x = tap - middle - phase / PHASES;
        if (Math.abs(x) > middle) continue;
        const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
        const window = 0.54 + 0.46 * Math.cos((Math.PI * x) / middle);
        this.phases[row + tap] = sinc * window;
        sum += sinc * window;
      }
      for (let tap = 0; tap < HISTORY_SIZE; tap++) this.phases[row + tap] /= sum;
    }
  }

  pushInto(samples, emit) {
    const sampleCount = samples.length;
    if (sampleCount === 0) return;
    const maxOutput = this.ratio < 1 ? Math.ceil(sampleCount / this.ratio) + 2 : sampleCount;
    if (this.scratch.length < maxOutput) this.scratch = new Float32Array(maxOutput);
    const out = this.scratch;
    let written = 0;

    if (this.passthrough) {
      for (let i = 0; i < sampleCount; i++) out[written++] = clamp(samples[i]);
      emit(out, written);
      return;
    }

    if (this.ratio < 1) {
      for (let i = 0; i < sampleCount; i++) {
        const sample = samples[i];
        const delta = sample - this.previous;
        for (; this.phase <= 1; this.phase += this.ratio) {
          out[written++] = clamp(this.previous + delta * this.phase);
        }
        this.phase -= 1;
        this.previous = sample;
      }
      if (written > 0) emit(out, written);
      return;
    }

    const { phases, history } = this;
    for (let i = 0; i < sampleCount; i++) {
      history[this.position] = samples[i];
      this.phase += 1;
      if (this.phase >= this.ratio) {
        this.phase -= this.ratio;
        const offset = this.phase * PHASES;
        const lower = Math.floor(offset);
        const blend = offset - lower;
        const row = lower * HISTORY_SIZE;
        let value = 0;
        for (let tap = 0; tap < HISTORY_SIZE; tap++) {
          const low = phases[row + tap];
          const coefficient = low + (phases[row + HISTORY_SIZE + tap] - low) * blend;
          value += history[(this.position - tap) & HISTORY_MASK] * coefficient;
        }
        out[written++] = clamp(value);
      }
      this.position = (this.position + 1) & HISTORY_MASK;
    }
    if (written > 0) emit(out, written);
  }

  push(samples) {
    let result = new Float32Array(0);
    this.pushInto(samples, (out, count) => {
      result = out.slice(0, count);
    });
    return result;
  }

  flush() {
    return this.phases.length === 0 ? new Float32Array(0) : this.push(new Float32Array(HISTORY_SIZE - 1));
  }
}
