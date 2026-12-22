import { mapOpenCodeAnswers, mapOpenCodeForm } from '../providers/opencode/mapping.mjs';

// Temporary compatibility shim until Chat uses the provider-neutral event layer (Task 6).
export { mapOpenCodeAnswers as formAnswer, mapOpenCodeForm as formQuestions };
