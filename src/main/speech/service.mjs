import { SPEECH_MODELS, getSpeechModel, resolveSpeechModelPath } from './catalog.mjs';
import { downloadSpeechModel, isSpeechModelInstalled } from './download.mjs';
import { createSpeechEngine } from './engine.mjs';
import { normalizeVoiceSettings, readVoiceSettings, writeVoiceSettings } from './settings.mjs';
import { decodeSpeechPcm16, MAX_DICTATION_SAMPLES } from '../../shared/speech.js';

export class SpeechService {
  constructor({
    modelsDir,
    settingsPath,
    engine = createSpeechEngine(),
    download = downloadSpeechModel,
    onChange = () => {},
    idleUnloadMs = 300000,
    progressIntervalMs = 100,
  }) {
    this.modelsDir = modelsDir;
    this.settingsPath = settingsPath;
    this.engine = engine;
    this.download = download;
    this.onChange = onChange;
    this.idleUnloadMs = idleUnloadMs;
    this.progressIntervalMs = progressIntervalMs;
    this.settings = normalizeVoiceSettings(null);
    this.downloadState = null;
    this.downloadTask = null;
    this.downloadToken = 0;
    this.transcribing = false;
    this.error = null;
    this.idleTimer = null;
    this.disposed = false;
  }

  init() {
    this.settings = readVoiceSettings(this.settingsPath);
  }

  status() {
    return this._status();
  }

  update(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Invalid voice settings.');
    }
    if ('enabled' in input && typeof input.enabled !== 'boolean') {
      throw new Error('Invalid enabled setting.');
    }
    if ('modelId' in input && (typeof input.modelId !== 'string' || !getSpeechModel(input.modelId))) {
      throw new Error('Unknown speech model.');
    }
    const next = normalizeVoiceSettings({
      enabled: 'enabled' in input ? input.enabled : this.settings.enabled,
      modelId: 'modelId' in input ? input.modelId : this.settings.modelId,
    });
    const changed = next.modelId !== this.settings.modelId || (this.settings.enabled && !next.enabled);
    const saved = writeVoiceSettings(this.settingsPath, next);
    this.settings = saved;
    this.error = null;
    if (changed) {
      this._cancelDownload();
      this._clearIdleTimer();
      this.engine.dispose();
    }
    this._emit();
    return this._status();
  }

  startDownload(modelId) {
    const model = getSpeechModel(modelId);
    if (!model) throw new Error('Unknown speech model.');
    if (this.downloadState) {
      if (this.downloadState.modelId === modelId) return this._status();
      throw new Error('Another speech model download is in progress.');
    }
    if (isSpeechModelInstalled(this.modelsDir, model)) {
      this.error = null;
      this._emit();
      return this._status();
    }
    const controller = new AbortController();
    const token = ++this.downloadToken;
    this.error = null;
    this.downloadState = { modelId, received: 0, total: model.size, controller };
    let lastEmit = Date.now();
    const onProgress = (progress) => {
      if (token !== this.downloadToken || !this.downloadState) return;
      const received = Math.max(0, Math.min(Number(progress?.received) || 0, model.size));
      this.downloadState.received = received;
      const now = Date.now();
      if (received >= model.size || now - lastEmit >= this.progressIntervalMs) {
        lastEmit = now;
        this._emit();
      }
    };
    let task;
    try {
      task = this.download({ model, modelsDir: this.modelsDir, signal: controller.signal, onProgress });
    } catch (error) {
      task = Promise.reject(error);
    }
    this.downloadTask = Promise.resolve(task).then(
      () => {
        if (token !== this.downloadToken) return;
        this.downloadState = null;
        this.error = null;
        this._emit();
      },
      (error) => {
        if (token !== this.downloadToken) return;
        const aborted = controller.signal.aborted;
        this.downloadState = null;
        if (!aborted) this.error = error?.message || 'Could not download the speech model.';
        this._emit();
      },
    );
    this._emit();
    return this._status();
  }

  cancelDownload() {
    this._cancelDownload();
    this.error = null;
    this._emit();
    return this._status();
  }

  async transcribe(pcm16Buffer) {
    if (!(pcm16Buffer instanceof ArrayBuffer)) throw new Error('Speech audio must be a buffer.');
    if (pcm16Buffer.byteLength === 0) throw new Error('The recording was empty.');
    if (pcm16Buffer.byteLength % 2 !== 0) throw new Error('Invalid audio data.');
    if (pcm16Buffer.byteLength / 2 > MAX_DICTATION_SAMPLES) throw new Error('Recording is too long.');
    if (!this.settings.enabled) throw new Error('Dictation is turned off.');
    const model = getSpeechModel(this.settings.modelId);
    if (!model || !isSpeechModelInstalled(this.modelsDir, model)) {
      throw new Error('Install the selected speech model first.');
    }
    if (this.transcribing) throw new Error('A dictation is already being transcribed.');
    this._clearIdleTimer();
    this.error = null;
    this.transcribing = true;
    this._emit();
    let succeeded = false;
    try {
      const pcm = decodeSpeechPcm16(new Int16Array(pcm16Buffer));
      await this.engine.load({ modelPath: resolveSpeechModelPath(this.modelsDir, model) });
      const text = await this.engine.transcribe(pcm);
      succeeded = true;
      return { text };
    } catch (error) {
      this.error = error?.message || 'Could not transcribe the recording.';
      this.engine.dispose();
      throw error;
    } finally {
      this.transcribing = false;
      if (succeeded) this._scheduleIdleUnload();
      this._emit();
    }
  }

  dispose() {
    this.disposed = true;
    this._cancelDownload();
    this._clearIdleTimer();
    this.engine.dispose();
  }

  _status() {
    return {
      enabled: this.settings.enabled,
      modelId: this.settings.modelId,
      models: SPEECH_MODELS.map((model) => ({
        id: model.id,
        name: model.name,
        description: model.description,
        size: model.size,
        languages: model.languages,
        license: model.license,
        installed: isSpeechModelInstalled(this.modelsDir, model),
      })),
      download: this.downloadState
        ? {
            modelId: this.downloadState.modelId,
            received: this.downloadState.received,
            total: this.downloadState.total,
          }
        : null,
      transcribing: this.transcribing,
      error: this.error,
    };
  }

  _emit() {
    if (!this.disposed) this.onChange(this._status());
  }

  _cancelDownload() {
    const state = this.downloadState;
    if (!state) return;
    this.downloadToken++;
    this.downloadState = null;
    state.controller.abort();
  }

  _clearIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  _scheduleIdleUnload() {
    this._clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.transcribing) this.engine.dispose();
    }, this.idleUnloadMs);
    this.idleTimer.unref?.();
  }
}
