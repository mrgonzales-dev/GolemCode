const normalizeText = (value) => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveOptionValue = (question, value) => {
  if (question.options.some((option) => option.value === value)) return value;
  const label = value.trim();
  return label.length > 0 &&
    question.options.some((option) => option.value === undefined && option.label.trim() === label)
    ? label
    : null;
};

/** The draft's selections that name an offered option, deduplicated, in selection order. */
export function normalizeSelectedOptionValues(question, value) {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(value.map((entry) => resolveOptionValue(question, entry)).filter((entry) => entry !== null)),
  );
}

/** The answer to submit for one question, or null while it is unanswered. */
export function resolveQuestionAnswer(question, draft) {
  const selectionsRequired =
    question.multiSelect === true && question.required === true && question.minSelections !== undefined;
  const customAnswer = question.allowCustomAnswer === false ? null : normalizeText(draft?.customAnswer);
  if (customAnswer !== null && !selectionsRequired) return customAnswer;
  if (question.required === false && question.options.length === 0) return '';
  const selectedOptionValues = normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  if (question.multiSelect) {
    // Checking nothing answers "none of these" unless the provider requires a choice.
    if (selectedOptionValues.length === 0) {
      return selectionsRequired ? null : (customAnswer ?? (question.required ? null : []));
    }
    return selectedOptionValues.length >= (question.minSelections ?? 1) ? selectedOptionValues : null;
  }
  return selectedOptionValues[0] ?? customAnswer;
}

export function toggleQuestionOption(question, draft, optionValue) {
  const resolved = resolveOptionValue(question, optionValue);
  if (resolved === null) return draft ?? {};
  if (question.multiSelect) {
    const selectedOptionValues = normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
    const next = selectedOptionValues.includes(resolved)
      ? selectedOptionValues.filter((value) => value !== resolved)
      : [...selectedOptionValues, resolved];
    return { customAnswer: '', ...(next.length > 0 ? { selectedOptionValues: next } : {}) };
  }
  return { customAnswer: '', selectedOptionValues: [resolved] };
}

export function setQuestionCustomAnswer(question, draft, customAnswer) {
  if (question.allowCustomAnswer === false) return draft ?? {};
  const selectedOptionValues =
    customAnswer.trim().length > 0 ? undefined : normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  return {
    customAnswer,
    ...(selectedOptionValues?.length ? { selectedOptionValues } : {}),
  };
}

export function isQuestionOptionSelected(question, draft, optionValue) {
  if (question.allowCustomAnswer !== false && normalizeText(draft?.customAnswer) !== null) return false;
  const resolved = resolveOptionValue(question, optionValue);
  return resolved !== null && normalizeSelectedOptionValues(question, draft?.selectedOptionValues).includes(resolved);
}

/** Answers keyed by question id, or null while a required question is still unanswered. */
export function buildQuestionAnswers(questions, drafts) {
  const entries = [];
  for (const question of questions) {
    const answer = resolveQuestionAnswer(question, drafts[question.id]);
    if (answer === null) {
      if (question.required === false) continue;
      return null;
    }
    entries.push([question.id, answer]);
  }
  return Object.fromEntries(entries);
}

export function deriveQuestionProgress(questions, drafts, questionIndex) {
  const normalizedIndex = questions.length === 0 ? 0 : Math.max(0, Math.min(questionIndex, questions.length - 1));
  const activeQuestion = questions[normalizedIndex] ?? null;
  const activeDraft = activeQuestion ? drafts[activeQuestion.id] : undefined;
  const resolvedAnswer = activeQuestion ? resolveQuestionAnswer(activeQuestion, activeDraft) : null;
  const customAnswer = activeQuestion?.allowCustomAnswer === false ? '' : (activeDraft?.customAnswer ?? '');
  const answeredQuestionCount = questions.reduce(
    (count, question) => (resolveQuestionAnswer(question, drafts[question.id]) !== null ? count + 1 : count),
    0,
  );
  return {
    questionIndex: normalizedIndex,
    activeQuestion,
    activeDraft,
    selectedOptionValues: activeQuestion
      ? normalizeSelectedOptionValues(activeQuestion, activeDraft?.selectedOptionValues)
      : [],
    customAnswer,
    resolvedAnswer,
    usingCustomAnswer: customAnswer.trim().length > 0,
    answeredQuestionCount,
    isLastQuestion: questions.length === 0 ? true : normalizedIndex >= questions.length - 1,
    isComplete: buildQuestionAnswers(questions, drafts) !== null,
    canAdvance: activeQuestion !== null && buildQuestionAnswers([activeQuestion], drafts) !== null,
  };
}

/** Format an answer value for timeline history, mapping option values back to labels. */
export function questionAnswerText(question, value) {
  if (typeof value === 'string') {
    const option = question?.options?.find((candidate) => candidate.value === value);
    return option ? option.label : value;
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => questionAnswerText(question, entry))
      .filter(Boolean)
      .join(', ');
  }
  if (value && typeof value === 'object' && value.answers) {
    return questionAnswerText(question, value.answers);
  }
  return '';
}

/** Pending form requests for a conversation, in creation order. */
export function pendingFormItems(turns = []) {
  return (turns ?? [])
    .flatMap((turn) => turn.items ?? [])
    .map((item, index) => ({ item, index }))
    .filter(
      ({ item }) =>
        item.kind === 'form' && item.status === 'pending' && Array.isArray(item.questions) && item.questions.length > 0,
    )
    .sort((left, right) => {
      const created = (left.item.created ?? 0) - (right.item.created ?? 0);
      return created || left.index - right.index;
    })
    .map(({ item }) => item);
}

export function questionDraftKey(conversationId, requestId) {
  return String(conversationId) + ':' + String(requestId);
}
