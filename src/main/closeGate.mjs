// Coordinates a single window-close request between the main process and the
// renderer. The main process owns the native window; the renderer owns the
// unsaved-changes dialog. The first close attempt is blocked while the
// renderer is consulted, and the final decision forces the window closed or
// leaves it open.
//
// This exists because Chromium blocks window.confirm() inside beforeunload
// handlers (it returns false), which made the old renderer guard cancel every
// close once a workflow was dirty.
export class CloseGate {
  constructor() {
    this.forced = false;
    this.pending = false;
  }

  // Called from the window's `close` event.
  // Returns block=true when the event should be preventDefaulted.
  // notify=true only for the first attempt of a close request.
  attempt() {
    if (this.forced) return { block: false, notify: false };
    if (this.pending) return { block: true, notify: false };
    this.pending = true;
    return { block: true, notify: true };
  }

  // Called when the renderer reports its unsaved-changes decision.
  resolve(allow) {
    this.pending = false;
    if (!allow) return { close: false };
    this.forced = true;
    return { close: true };
  }

  // Drop an unanswered request, e.g. after the renderer reloads.
  resetPending() {
    this.pending = false;
  }
}
