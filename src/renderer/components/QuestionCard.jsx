import { useState } from 'react';
import { ChevronRight, CircleHelp, CircleX, Square } from 'lucide-react';
import { questionAnswerText } from '../lib/pendingUserInput.js';

export function QuestionCard({ item }) {
  const [open, setOpen] = useState(false);
  if (item.status === 'pending') {
    return (
      <div className="question-row pending" role="status">
        <CircleHelp size={14} aria-hidden="true" />
        <span>Input requested</span>
        <span className="question-row-note">Waiting for your answer</span>
      </div>
    );
  }
  if (item.status === 'declined') {
    return (
      <div className="question-row">
        <CircleX size={14} aria-hidden="true" />
        <span>Question declined</span>
        {item.error && <span className="question-row-note">{item.error}</span>}
      </div>
    );
  }
  if (item.status !== 'completed') {
    return (
      <div className="question-row">
        <Square size={10} aria-hidden="true" />
        <span>{item.status === 'unconfirmed' ? 'Answer delivery unconfirmed' : 'Question closed'}</span>
      </div>
    );
  }
  const entries = (item.questions ?? []).filter((question) => item.answer && Object.hasOwn(item.answer, question.id));
  return (
    <div className="question-card">
      <button
        type="button"
        className="question-row question-history-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight size={13} className={'question-chevron' + (open ? ' open' : '')} aria-hidden="true" />
        <CircleHelp size={14} aria-hidden="true" />
        <span>Answered questions</span>
      </button>
      {open && (
        <div className="question-history">
          {!item.questions?.length ? (
            <p className="question-history-empty">Answered</p>
          ) : entries.length === 0 ? (
            <p className="question-history-empty">Answered elsewhere</p>
          ) : (
            entries.map((question) => {
              const value = item.answer[question.id];
              const answerText =
                Array.isArray(value) && value.length === 0
                  ? 'None selected'
                  : questionAnswerText(question, value) || 'Skipped';
              return (
                <div className="question-answer-entry" key={question.id}>
                  <div className="question-answer-question">
                    {question.header && question.header !== question.question && (
                      <span className="question-answer-header">{question.header}</span>
                    )}
                    {question.question}
                  </div>
                  <div className="question-answer-text">{answerText}</div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
