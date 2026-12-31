import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

export function SlashCommandMenu({
  anchor,
  palette,
  value,
  commands,
  emptyMessage = 'No matching commands',
  active,
  onChange,
  onKeyDown,
  onSelect,
  onDismiss,
}) {
  const popover = useRef(null);

  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      const menu = popover.current;
      if (!rect || !menu) return;
      const above = rect.top - 44;
      menu.style.left = rect.left + 'px';
      menu.style.width = Math.min(rect.width, 360) + 'px';
      menu.style.top = (above >= menu.offsetHeight ? rect.top - menu.offsetHeight - 8 : rect.bottom + 8) + 'px';
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(popover.current);
    if (anchor.current) observer.observe(anchor.current);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [anchor]);

  useLayoutEffect(() => {
    const dismiss = (event) => {
      if (!popover.current?.contains(event.target) && !anchor.current?.contains(event.target)) onDismiss();
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [anchor, onDismiss]);

  useLayoutEffect(() => {
    popover.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return createPortal(
    <div className="slash-popover" ref={popover}>
      {palette && (
        <input
          autoFocus
          role="combobox"
          aria-label="Slash commands"
          aria-expanded="true"
          aria-controls="slash-command-options"
          aria-activedescendant={commands[active] ? 'slash-command-' + commands[active].id : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
      )}
      <div className="slash-options" id="slash-command-options" role="listbox" aria-label="Slash commands">
        {commands.length === 0 && <p>{emptyMessage}</p>}
        {commands.map(({ id, label, description, unavailable }, index) => (
          <button
            type="button"
            tabIndex={-1}
            key={id}
            id={'slash-command-' + id}
            role="option"
            aria-selected={index === active}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => onSelect(id)}
          >
            <strong>{label ?? '/' + id}</strong>
            <span>{unavailable || description}</span>
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
