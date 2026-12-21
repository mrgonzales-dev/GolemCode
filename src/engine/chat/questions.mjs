const text = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);

/**
 * Map an OpenCode form into the normalized question shape used by the UI.
 * Mirrors T3 Code's supported OpenCode form subset (string + multiselect).
 */
export function formQuestions(form) {
  const questions = [];
  for (const [index, field] of (form?.fields ?? []).entries()) {
    if (field.type === 'external') return { unsupported: 'a link to open' };
    if (field.type !== 'string' && field.type !== 'multiselect') {
      return { unsupported: `a ${field.type} value` };
    }
    if (field.hidden === true) return { unsupported: 'a hidden field' };
    if ((field.when?.length ?? 0) > 0) return { unsupported: 'a field that depends on another' };
    const header = text(field.title, `Question ${index + 1}`);
    const minItems = field.type === 'multiselect' ? (field.minItems ?? 0) : 0;
    const options = (field.options ?? []).map((option) => {
      const label = text(option.label, text(option.value, 'Option'));
      return {
        label,
        description: text(option.description, label),
        ...(option.value !== undefined ? { value: option.value } : {}),
      };
    });
    questions.push({
      id: field.key,
      header,
      question: text(field.description, header),
      options,
      multiSelect: field.type === 'multiselect',
      allowCustomAnswer: field.custom === true || options.length === 0,
      ...(field.required === true || minItems > 0 ? { required: true } : {}),
      ...(minItems > 1 ? { minSelections: minItems } : {}),
    });
  }
  return { questions };
}

/** Serialize normalized question answers into OpenCode's form answer map. */
export function formAnswer(form, answers) {
  const answer = {};
  for (const field of form?.fields ?? []) {
    const raw = answers?.[field.key];
    const values = (Array.isArray(raw) ? raw : [raw]).filter(
      (value) => typeof value === 'string' && value.trim().length > 0,
    );
    if (field.type === 'multiselect' && (Array.isArray(raw) || values.length > 0)) {
      answer[field.key] = values;
    } else if (values.length > 0) {
      answer[field.key] = values.join(', ');
    }
  }
  return answer;
}
