// Small helpers for the page around the game.

export const $ = (id) => document.getElementById(id);

/** Creates an element: `el('button', { type: 'button', className: 'quiet' }, 'Text', child)`. */
export function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

/** Writes to the page only when something changed, which is far cheaper than doing it every frame. */
export function updater() {
  const shown = {};
  return (key, value, apply) => {
    if (shown[key] === value) return;
    shown[key] = value;
    apply(value);
  };
}
