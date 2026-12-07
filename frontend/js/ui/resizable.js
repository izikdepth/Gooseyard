import * as storage from "../storage.js";

/**
 * Clamp a numeric dimension into inclusive bounds.
 */
export function clampSize(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Set or clear a pixel CSS custom property on an element.
 */
export function setCssPx(element, prop, value, unit = "px") {
  if (!element) return;
  if (value == null || Number.isNaN(value)) {
    element.style.removeProperty(prop);
  } else {
    element.style.setProperty(prop, `${Math.round(value)}${unit}`);
  }
}

/**
 * Wire pointer drag, keyboard arrow nudges, double-click reset, and persistence
 * for every `[data-resize]` separator within `root`.
 */
export function bindResizableHandles({
  root,
  storageKey,
  initialState = {},
  captureSnapshot,
  applyState,
  specs,
  store = storage,
  signal,
}) {
  if (!root || !specs) return null;

  let state = { ...initialState };
  const apply = () => applyState(state);

  const persist = () => {
    if (!storageKey) return;
    store.set(storageKey, state).catch(() => {});
  };

  if (storageKey) {
    store
      .get(storageKey, null)
      .then((saved) => {
        if (!root.isConnected || !saved || typeof saved !== "object") return;
        state = { ...initialState, ...saved };
        apply();
      })
      .catch(() => {});
  }

  root.querySelectorAll(".pane-resize-handle[data-resize]").forEach((handle) => {
    const spec = specs[handle.dataset.resize];
    if (!spec) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let snapshot = null;

    const endDrag = (event) => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove("is-active");
      document.body.style.userSelect = "";
      if (event?.pointerId != null) {
        try {
          handle.releasePointerCapture(event.pointerId);
        } catch (_error) {}
      }
      persist();
    };

    const listenerOpts = signal ? { signal } : undefined;

    handle.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        dragging = true;
        startX = event.clientX;
        startY = event.clientY;
        snapshot = captureSnapshot ? captureSnapshot() : {};
        handle.classList.add("is-active");
        document.body.style.userSelect = "none";
        try {
          handle.setPointerCapture(event.pointerId);
        } catch (_error) {}
      },
      listenerOpts,
    );

    handle.addEventListener(
      "pointermove",
      (event) => {
        if (!dragging || !snapshot) return;
        spec.update(state, snapshot, event.clientX - startX, event.clientY - startY);
        apply();
      },
      listenerOpts,
    );

    handle.addEventListener("pointerup", endDrag, listenerOpts);
    handle.addEventListener("pointercancel", endDrag, listenerOpts);

    handle.addEventListener(
      "dblclick",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        spec.reset(state);
        apply();
        persist();
      },
      listenerOpts,
    );

    handle.addEventListener(
      "keydown",
      (event) => {
        const step = event.shiftKey ? 32 : 12;
        const deltas = {
          ArrowLeft: [-step, 0],
          ArrowRight: [step, 0],
          ArrowUp: [0, -step],
          ArrowDown: [0, step],
        };
        const delta = deltas[event.key];
        if (!delta) return;
        const [dx, dy] = delta;
        if ((spec.axis === "x" && dx === 0) || (spec.axis === "y" && dy === 0)) {
          return;
        }
        event.preventDefault();
        const snap = captureSnapshot ? captureSnapshot() : {};
        spec.update(state, snap, dx, dy);
        apply();
        persist();
      },
      listenerOpts,
    );
  });

  if (signal) {
    signal.addEventListener(
      "abort",
      () => {
        document.body.style.userSelect = "";
      },
      { once: true },
    );
  }

  return {
    getState: () => ({ ...state }),
    apply,
  };
}
