import { useState, type KeyboardEvent } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { usePatchSession } from "../../lib/api.tsx";
import panels from "../ReplayPanels.module.css";
import styles from "./MatchNotes.module.css";

/**
 * My notes on a match, in Markdown. Shown formatted, with Edit; raw HTML in a
 * note isn't rendered and links open outside the app. Ctrl+Enter (⌘+Enter)
 * saves and Escape cancels while editing.
 */
export function MatchNotes({ sessionId, note }: { sessionId: string; note: string | null }) {
  const patch = usePatchSession();
  return (
    <NotesEditor
      id={sessionId}
      note={note}
      saving={patch.isPending}
      error={patch.isError ? patch.error.message : null}
      onSave={(text, done) => patch.mutate({ id: sessionId, body: { note: text } }, { onSuccess: done })}
    />
  );
}

/** Markdown notes, shown formatted with Edit, or a textarea while editing (a match's, a player's). */
export function NotesEditor({
  id: sessionId,
  note,
  saving,
  error,
  onSave,
}: {
  id: string;
  note: string | null;
  saving: boolean;
  error: string | null;
  /** Save the note (null when emptied); call `done` once saved. */
  onSave: (text: string | null, done: () => void) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;

  const save = () => {
    if (draft === null) return;
    const text = draft.trim();
    onSave(text || null, () => setDraft(null));
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDraft(null);
    }
  };

  if (!editing && !note)
    return (
      <div className={styles.empty}>
        <button type="button" className={panels.button} onClick={() => setDraft("")}>
          Add notes
        </button>
      </div>
    );

  return (
    <section className={`card ${styles.notes}`} aria-labelledby={`notes-${sessionId}`}>
      <div className={styles.head}>
        <h2 id={`notes-${sessionId}`} className={styles.title}>
          Notes
        </h2>
        {!editing && (
          <button type="button" className={panels.button} aria-label="Edit notes" onClick={() => setDraft(note ?? "")}>
            Edit
          </button>
        )}
      </div>
      {editing ? (
        <>
          <textarea
            className={styles.text}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={keys}
            aria-label="Notes"
            aria-describedby={`notes-hint-${sessionId}`}
            maxLength={20_000}
            autoFocus
          />
          <div className={styles.actions}>
            <button type="button" className={panels.button} data-kind="primary" disabled={saving} onClick={save}>
              Save
            </button>
            <button type="button" className={panels.button} disabled={saving} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <span id={`notes-hint-${sessionId}`} className="muted">
              Markdown. Ctrl+Enter saves.
            </span>
          </div>
          {error && (
            <p role="alert" className={styles.error}>
              Couldn’t save the notes: {error}
            </p>
          )}
        </>
      ) : (
        <div className={styles.body}>
          <Markdown remarkPlugins={[remarkGfm]} components={{ a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" /> }}>
            {note}
          </Markdown>
        </div>
      )}
    </section>
  );
}
