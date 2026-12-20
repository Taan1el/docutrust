import React, { useEffect, useRef } from 'react';

export interface FieldProblem {
  /** Id of the field the problem is about. Without one the message is plain text. */
  fieldId?: string;
  message: string;
}

interface ErrorSummaryProps {
  problems: FieldProblem[];
  /** Heading level, so the summary fits under the heading of the form it sits in. */
  level?: 3 | 4;
  id: string;
}

/**
 * Lists what went wrong after a form is submitted, takes focus so a screen
 * reader reads it and a keyboard user starts there, and links each message to
 * its field. Pass a new array for every failed submit so focus moves again.
 */
export const ErrorSummary: React.FC<ErrorSummaryProps> = ({ problems, level = 3, id }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (problems.length > 0) ref.current?.focus();
  }, [problems]);

  if (problems.length === 0) return null;
  const Heading = level === 3 ? 'h3' : 'h4';

  return (
    <div ref={ref} className="error-summary" role="alert" tabIndex={-1} aria-labelledby={`${id}-title`}>
      <Heading id={`${id}-title`} className="error-summary-title">There is a problem</Heading>
      <ul className="error-summary-list">
        {problems.map((problem) => (
          <li key={`${problem.fieldId ?? 'general'}:${problem.message}`}>
            {problem.fieldId ? (
              <a
                href={`#${problem.fieldId}`}
                onClick={(event) => {
                  const field = document.getElementById(problem.fieldId as string);
                  if (!field) return;
                  event.preventDefault();
                  field.focus();
                }}
              >
                {problem.message}
              </a>
            ) : (
              problem.message
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};
