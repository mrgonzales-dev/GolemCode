import { join } from 'node:path';

export const DEFAULT_SPEECH_MODEL_ID = 'handy-computer/parakeet-unified-en-0.6b-gguf';

export const SPEECH_MODELS = Object.freeze(
  [
    {
      id: DEFAULT_SPEECH_MODEL_ID,
      revision: '7e948f21b7bdbac698d3318db9d350f1096f3b6c',
      name: 'Parakeet Unified English 0.6B',
      description: 'Best all-around choice for English dictation',
      filename: 'parakeet-unified-en-0.6b-Q8_0.gguf',
      size: 731357568,
      sha256: '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795',
      languages: ['en'],
      license: 'other',
      recommended: true,
    },
    {
      id: 'handy-computer/canary-180m-flash-gguf',
      revision: '46b86384d1db59108d6e060a0fc00924cb58499f',
      name: 'Canary 180M Flash',
      description: 'Tiny, fast, and runs well on any hardware',
      filename: 'canary-180m-flash-Q8_0.gguf',
      size: 218447648,
      sha256: 'f942ab746040b531a29ab78ca3afc8dc9564efd8e4c942b5541e53644be9c408',
      languages: ['en', 'de', 'es', 'fr'],
      license: 'cc-by-4.0',
      recommended: true,
    },
    {
      id: 'handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf',
      revision: '6d44e540bc31b0de1dbe174a3cea87f53a7f22fb',
      name: 'Nemotron Streaming 3.5',
      description: 'Fast and accurate transcription in many European languages',
      filename: 'nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf',
      size: 751094240,
      sha256: 'b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c',
      languages: [
        'en',
        'es',
        'fr',
        'it',
        'pt',
        'nl',
        'de',
        'tr',
        'ru',
        'ar',
        'hi',
        'ja',
        'ko',
        'vi',
        'uk',
        'pl',
        'sv',
        'cs',
        'nb',
        'da',
        'bg',
        'fi',
        'hr',
        'sk',
        'zh',
        'hu',
        'ro',
        'et',
      ],
      license: 'other',
      recommended: false,
    },
  ].map((model) => Object.freeze({ ...model, languages: Object.freeze(model.languages) })),
);

export function getSpeechModel(id) {
  return SPEECH_MODELS.find((model) => model.id === id) ?? null;
}

export function speechModelUrl(model) {
  return `https://huggingface.co/${model.id}/resolve/${model.revision}/${model.filename}`;
}

export function resolveSpeechModelPath(modelsDir, model) {
  return join(modelsDir, ...model.id.split('/'), model.filename);
}
