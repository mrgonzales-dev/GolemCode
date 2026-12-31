import { ArrowDown, ArrowUp, ChevronRight, CornerLeftUp, Folder, FolderOpen, FolderPlus, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import '../styles/projectFinder.css';

const addShortcut = /Mac/.test(navigator.platform) ? '⌘↵' : 'Ctrl+↵';

export function ProjectFinder({ projects, onAdd, onClose }) {
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const busyRef = useRef(false);
  const titleId = useId();
  const listId = useId();
  const [path, setPath] = useState('~/');
  const [listing, setListing] = useState(null);
  const [active, setActive] = useState(-1);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    dialog.showModal();
    inputRef.current.focus();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const data = await projects.browseFolders(path);
        if (current) setListing(data);
      } catch (error) {
        if (current) setListing({ error: error.message });
      }
    }, 90);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path, projects]);

  useEffect(() => {
    if (active >= 0) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);

  const folders = listing?.folders ?? [];
  const rows = listing?.parent ? [{ name: 'Parent folder', path: listing.parent, parent: true }, ...folders] : folders;

  function editPath(value) {
    if (value === path) return;
    setPath(value);
    setListing(null);
    setActive(-1);
    setActionError('');
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  function enterFolder(folder) {
    if (busyRef.current) return;
    editPath(folder.path);
    inputRef.current.focus();
  }

  async function submit(pickPath) {
    if (busyRef.current) return;
    busyRef.current = true;
    setPending(true);
    setActionError('');
    try {
      const selected = await pickPath();
      if (selected) await onAdd(selected);
    } catch (error) {
      setActionError(error.message || 'Could not add the project.');
    } finally {
      busyRef.current = false;
      setPending(false);
      inputRef.current?.focus();
    }
  }

  function handlePathKey(event) {
    if (event.nativeEvent.isComposing || pending) return;
    const { key, altKey, shiftKey, ctrlKey, metaKey } = event;
    if (key === 'Enter') {
      event.preventDefault();
      if (!ctrlKey && !metaKey && rows[active]) enterFolder(rows[active]);
      else if (listing?.target) void submit(() => listing.target);
    } else if (!altKey && !ctrlKey && !metaKey && !shiftKey) {
      if ((key === 'ArrowDown' || key === 'ArrowUp') && rows.length) {
        event.preventDefault();
        const step = key === 'ArrowDown' ? 1 : -1;
        setActive((index) => (index < 0 && step < 0 ? rows.length - 1 : (index + step + rows.length) % rows.length));
      }
      if (key === 'Tab') {
        const completion = rows[active] ?? (!listing?.target && folders.length === 1 ? folders[0] : null);
        if (completion) {
          event.preventDefault();
          enterFolder(completion);
        }
      }
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="project-finder"
      aria-labelledby={titleId}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busyRef.current) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busyRef.current) onClose();
      }}
    >
      <div className="project-finder-panel">
        <header className="project-finder-header">
          <FolderPlus size={17} aria-hidden="true" />
          <h2 id={titleId}>Add project</h2>
          <button type="button" aria-label="Close project finder" disabled={pending} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="project-finder-path">
          <FolderOpen size={17} aria-hidden="true" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Folder path"
            aria-autocomplete="list"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Type a folder path"
            value={path}
            readOnly={pending}
            onChange={(event) => editPath(event.target.value)}
            onKeyDown={handlePathKey}
          />
          <button
            type="button"
            className="project-finder-add"
            aria-keyshortcuts={/Mac/.test(navigator.platform) ? 'Meta+Enter' : 'Control+Enter'}
            disabled={pending || !listing?.target}
            onClick={() => void submit(() => listing.target)}
          >
            Add folder <kbd>{addShortcut}</kbd>
          </button>
        </div>

        <div className="project-finder-results">
          {listing?.directory && (
            <div className="project-finder-location" title={listing.directory} dir="auto">
              {listing.directory}
            </div>
          )}
          <div id={listId} role="listbox" aria-label="Folders" ref={listRef} className="project-finder-list">
            {rows.map((folder, index) => (
              <div
                key={folder.path}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={active === index}
                className="project-finder-row"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => enterFolder(folder)}
              >
                {folder.parent ? (
                  <CornerLeftUp size={15} aria-hidden="true" />
                ) : (
                  <Folder size={16} aria-hidden="true" />
                )}
                <span dir="auto">{folder.name}</span>
                <ChevronRight size={14} aria-hidden="true" />
              </div>
            ))}
          </div>
          {folders.length === 0 && !listing?.error && (
            <p className="project-finder-status" role="status">
              {listing ? 'No matching folders' : 'Looking for folders…'}
            </p>
          )}
          {(actionError || listing?.error) && (
            <p className="project-finder-error" role="alert">
              {actionError || listing.error}
            </p>
          )}
        </div>

        <footer className="project-finder-footer">
          <button
            type="button"
            disabled={pending}
            onClick={() => void submit(() => projects.pickFolder(listing?.directory))}
          >
            <FolderOpen size={15} aria-hidden="true" />
            System picker
          </button>
          <div className="project-finder-shortcuts">
            <span>
              <kbd>
                <ArrowUp size={11} aria-label="Up arrow" />
              </kbd>
              <kbd>
                <ArrowDown size={11} aria-label="Down arrow" />
              </kbd>{' '}
              Move
            </span>
            <span>
              <kbd>Tab</kbd> Complete
            </span>
            <span>
              <kbd>Esc</kbd> Close
            </span>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
