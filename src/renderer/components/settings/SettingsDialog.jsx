import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info, Mic, Plug, Settings2, X } from 'lucide-react';
import { nextFocusIndex } from '../../lib/dialogFocus.js';
import { SETTINGS_SECTIONS, normalizeSettingsSection } from '../../lib/settingsSections.js';

const SECTION_ICONS = { general: Settings2, providers: Plug, voice: Mic, about: Info };
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function SettingsDialog({ initialSection = 'general', onClose, returnFocusRef, renderSection }) {
  const [section, setSection] = useState(() => normalizeSettingsSection(initialSection));
  const activeSection = normalizeSettingsSection(section);
  const active = SETTINGS_SECTIONS.find((entry) => entry.id === activeSection);
  const panel = useRef(null);
  const opener = useRef(null);
  const backdropPress = useRef(false);

  useEffect(() => {
    const root = document.getElementById('root');
    opener.current =
      returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (root) root.inert = true;
    panel.current?.focus();
    return () => {
      if (root) root.inert = false;
      opener.current?.focus?.();
    };
  }, [returnFocusRef]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = [...(panel.current?.querySelectorAll(FOCUSABLE) ?? [])].filter(
        (element) => element.getClientRects().length > 0,
      );
      if (!elements.length) {
        event.preventDefault();
        panel.current?.focus();
        return;
      }
      const next = nextFocusIndex(elements.length, elements.indexOf(document.activeElement), event.shiftKey);
      event.preventDefault();
      elements[next]?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return createPortal(
    <div
      className="settings-viewport"
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
      }}
      onPointerUp={(event) => {
        if (event.target !== event.currentTarget) backdropPress.current = false;
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget) onClose();
        backdropPress.current = false;
      }}
    >
      <div
        ref={panel}
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
      >
        <nav className="settings-nav" aria-label="Settings sections">
          {SETTINGS_SECTIONS.map((entry) => {
            const Icon = SECTION_ICONS[entry.id] ?? Settings2;
            return (
              <button
                key={entry.id}
                type="button"
                className="settings-nav-item"
                aria-current={entry.id === activeSection ? 'page' : undefined}
                onClick={() => setSection(entry.id)}
              >
                <Icon size={15} />
                {entry.label}
              </button>
            );
          })}
        </nav>
        <div className="settings-content">
          <header className="settings-header">
            <h2 id="settings-title">{active?.label}</h2>
            <button type="button" className="icon-button settings-close" aria-label="Close settings" onClick={onClose}>
              <X size={16} />
            </button>
          </header>
          <div className="settings-scroll">{renderSection(activeSection)}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
