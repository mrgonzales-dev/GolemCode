import { useEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { deriveQuestionProgress, isQuestionOptionSelected } from '../lib/pendingUserInput.js';
import { Markdown } from './Markdown.jsx';

export function QuestionPanel({
  request,
  answers,
  questionIndex,
  isResponding,
  disabled = false,
  onToggleOption,
  onAdvance,
  onDismiss,
}) {
  const progress = deriveQuestionProgress(request.questions, answers, questionIndex);
  const activeQuestion = progress.activeQuestion;
  const advanceTimer = useRef(null);
  const multi = activeQuestion?.multiSelect === true;

  useEffect(() => {
    clearTimeout(advanceTimer.current);
    advanceTimer.current = null;
  }, [activeQuestion?.id, disabled, isResponding]);

  useEffect(
    () => () => {
      clearTimeout(advanceTimer.current);
    },
    [],
  );

  if (!activeQuestion) return null;

  function choose(questionId, optionValue) {
    if (disabled || isResponding) return;
    if (!onToggleOption(questionId, optionValue)) return;
    if (activeQuestion.multiSelect) return;
    clearTimeout(advanceTimer.current);
    advanceTimer.current = setTimeout(() => {
      advanceTimer.current = null;
      onAdvance();
    }, 200);
  }

  return (
    <div className="question-panel">
      <div className="question-panel-head">
        <span className="question-panel-header">{activeQuestion.header}</span>
        {request.questions.length > 1 && (
          <span className="question-panel-count">
            {progress.questionIndex + 1}/{request.questions.length}
          </span>
        )}
        {request.dismissible !== false && (
          <button
            type="button"
            className="question-dismiss"
            aria-label="Dismiss question without answering"
            title="Dismiss question without answering"
            disabled={disabled || isResponding}
            onClick={() => onDismiss(request.id)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="question-panel-body">
        <div className="question-text">
          <Markdown text={activeQuestion.question} />
        </div>
        {activeQuestion.options.length > 0 && (
          <div className="question-options" role="group" aria-label={activeQuestion.question}>
            {activeQuestion.options.map((option) => {
              const optionValue = option.value ?? option.label;
              const selected = isQuestionOptionSelected(activeQuestion, progress.activeDraft, optionValue);
              return (
                <button
                  key={optionValue}
                  type="button"
                  className={
                    'question-option' + (multi ? ' question-option-multi' : '') + (selected ? ' selected' : '')
                  }
                  aria-pressed={selected}
                  disabled={disabled || isResponding}
                  onClick={() => choose(activeQuestion.id, optionValue)}
                >
                  <span className="question-option-indicator" aria-hidden="true">
                    {selected &&
                      (multi ? <Check size={11} strokeWidth={2.6} /> : <span className="question-option-dot" />)}
                  </span>
                  <span className="question-option-text">
                    <span className="question-option-label">{option.label}</span>
                    {option.description && option.description !== option.label && (
                      <span className="question-option-description">{option.description}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
