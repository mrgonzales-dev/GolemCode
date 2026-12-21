import { useState } from 'react';
import { Check } from 'lucide-react';

export function FormCard({ item, reply }) {
  const [answers, setAnswers] = useState({});
  const [custom, setCustom] = useState({});
  const update = (key, value) => setAnswers((previous) => ({ ...previous, [key]: value }));
  if (item.status !== 'pending') {
    return (
      <div className="activity-row">
        <Check size={14} />
        {item.name || 'Question'} <span>{item.status}</span>
      </div>
    );
  }
  return (
    <form
      className="approval"
      onSubmit={(event) => {
        event.preventDefault();
        const response = Object.fromEntries(
          item.fields.flatMap((field) => {
            let value = answers[field.key];
            if (field.type === 'multiselect' && custom[field.key]?.trim()) {
              value = [...new Set([...(value ?? []), custom[field.key].trim()])];
            } else if (value === '__golem_custom') value = custom[field.key]?.trim();
            if (field.type === 'boolean' && field.required && value === undefined) value = false;
            return value !== undefined && value !== '' ? [[field.key, value]] : [];
          }),
        );
        reply({ id: item.id, answer: response });
      }}
    >
      <strong>{item.name || 'Question from OpenCode'}</strong>
      {item.fields.map((field) => {
        const value = answers[field.key];
        const label = field.description || field.title || field.key;
        if (field.type === 'external') {
          return <p key={field.key}>{label}</p>;
        }
        if (field.type === 'multiselect') {
          return (
            <fieldset key={field.key}>
              <legend>{label}</legend>
              {field.options.map((option) => (
                <label key={option.value} className="checkbox">
                  <input
                    type="checkbox"
                    checked={value?.includes(option.value) ?? false}
                    onChange={(event) => {
                      update(
                        field.key,
                        event.target.checked
                          ? [...(value ?? []), option.value]
                          : value.filter((candidate) => candidate !== option.value),
                      );
                    }}
                  />
                  {option.label || option.value}
                </label>
              ))}
              {field.custom && (
                <input
                  aria-label={'Custom answer for ' + label}
                  placeholder="Custom answer"
                  value={custom[field.key] ?? ''}
                  onChange={(event) => setCustom((previous) => ({ ...previous, [field.key]: event.target.value }))}
                />
              )}
            </fieldset>
          );
        }
        return (
          <div className="answer-field" key={field.key}>
            <label htmlFor={item.id + field.key}>{label}</label>
            {field.options?.length ? (
              <>
                <select
                  id={item.id + field.key}
                  value={value ?? ''}
                  required={field.required}
                  onChange={(event) => update(field.key, event.target.value)}
                >
                  <option value="">Select an answer</option>
                  {field.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label || option.value}
                    </option>
                  ))}
                  {field.custom && <option value="__golem_custom">Custom answer</option>}
                </select>
                {value === '__golem_custom' && (
                  <input
                    required
                    aria-label={'Custom answer for ' + label}
                    value={custom[field.key] ?? ''}
                    onChange={(event) => setCustom((previous) => ({ ...previous, [field.key]: event.target.value }))}
                  />
                )}
              </>
            ) : field.type === 'boolean' ? (
              <input
                id={item.id + field.key}
                type="checkbox"
                checked={value ?? false}
                onChange={(event) => update(field.key, event.target.checked)}
              />
            ) : (
              <input
                id={item.id + field.key}
                type={['number', 'integer'].includes(field.type) ? 'number' : 'text'}
                step={field.type === 'number' ? 'any' : undefined}
                value={value ?? ''}
                required={field.required}
                onChange={(event) => {
                  const input = event.target;
                  update(field.key, input.type === 'number' && input.value !== '' ? input.valueAsNumber : input.value);
                }}
              />
            )}
          </div>
        );
      })}
      <div className="approval-actions">
        <button type="submit" disabled={item.replying}>
          Submit answer
        </button>
        <button type="button" disabled={item.replying} onClick={() => reply({ id: item.id, answer: null })}>
          Dismiss
        </button>
      </div>
    </form>
  );
}
