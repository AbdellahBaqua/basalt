// The settings panel of the replay page. It is made from the list in settings.js.
import { DEFAULTS, ITEMS, PARTS, changed, complete, problemWith } from './settings.js';

const KEPT_AS = 'basalt.training';
const make = (tag, props = {}, ...children) => {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
};
/** Without the leftovers of binary arithmetic, such as 0.30000000000000004. */
const tidy = (n) => Number(n.toPrecision(10));

export class Panel {
  /** `onChange(settings)` runs with every valid change. */
  constructor({ parts, command, name, copy, reset, onChange }) {
    Object.assign(this, { command, name, copy, reset, onChange });
    let kept = {};
    try { kept = JSON.parse(localStorage.getItem(KEPT_AS)) ?? {}; } catch { /* Storage is blocked, or holds something else. */ }
    this.settings = complete(kept);
    this.fields = new Map();
    for (const part of PARTS) {
      const rows = part.items.map((item) => this._row(item, part.title !== 'Learning'));
      // The learning has many settings that few people want to touch, so it starts folded.
      const section = make('details', { open: part.title !== 'Learning' }, make('summary', { textContent: part.title }));
      if (part.live) section.append(make('p', { className: 'hint', textContent: 'Changes show right away in the points of the ride you are watching.' }));
      section.append(...rows);
      parts.append(section);
    }
    name.addEventListener('input', () => this._write());
    reset.addEventListener('click', () => {
      this.settings = { ...DEFAULTS };
      for (const item of ITEMS) this._show(item);
      this._changed();
    });
    copy.addEventListener('click', () => this._copy());
    this._write();
  }

  _row(item, slides) {
    const id = `set-${item.key}`;
    const number = make('input', { id, type: 'number', min: item.min, max: item.max, step: item.whole ? 1 : 'any', required: true });
    const slider = slides ? make('input', { type: 'range', min: item.min, max: item.max, step: item.step, tabIndex: -1 }) : null;
    // The number does the same, and says so with a label.
    slider?.setAttribute('aria-hidden', 'true');
    const problem = make('p', { className: 'wrong', id: `${id}-wrong`, hidden: true });
    number.setAttribute('aria-describedby', problem.id);
    const row = make('div', { className: 'setting' }, make('label', { htmlFor: id, textContent: item.label }), number, make('span', { textContent: item.unit ?? '' }), ...(slider ? [slider] : []), problem);
    this.fields.set(item.key, { row, number, slider, problem });
    number.addEventListener('input', () => {
      const value = number.value.trim() === '' ? NaN : Number(number.value), wrong = problemWith(item.key, value);
      problem.hidden = !wrong;
      problem.textContent = !wrong ? '' : item.whole && !Number.isInteger(value) && Number.isFinite(value) ? 'Has to be a whole number.' : `Has to be between ${item.min.toLocaleString('en')} and ${item.max.toLocaleString('en')}.`;
      number.setAttribute('aria-invalid', String(Boolean(wrong)));
      if (!wrong) this._set(item, value, number);
    });
    // Leaving a field that makes no sense brings back the last value that did.
    number.addEventListener('change', () => { if (problemWith(item.key, Number(number.value)) || number.value.trim() === '') this._show(item); });
    slider?.addEventListener('input', () => this._set(item, tidy(Number(slider.value)), slider));
    this._show(item);
    return row;
  }

  _set(item, value, from) {
    this.settings = { ...this.settings, [item.key]: value };
    this._show(item, from);
    this._changed();
  }

  /** Brings a row up to date, except for the field that is being typed in. */
  _show(item, from = null) {
    const { row, number, slider, problem } = this.fields.get(item.key), value = this.settings[item.key];
    if (from !== number) number.value = String(value);
    if (slider && from !== slider) slider.value = String(value);
    if (from !== number) number.setAttribute('aria-invalid', 'false');
    if (from !== number) problem.hidden = true;
    row.classList.toggle('changed', value !== item.value);
  }

  _changed() {
    try { localStorage.setItem(KEPT_AS, JSON.stringify(changed(this.settings))); } catch { /* They last until the page closes. */ }
    this._write();
    this.onChange(this.settings);
  }

  /** The command that trains with these settings, on any computer that has the project. */
  _write() {
    const name = this.name.value.trim().replace(/[^\w.-]+/g, '-'), different = Object.entries(changed(this.settings));
    this.command.textContent = ['node training/train.mjs', ...(name ? [`--name ${name}`] : []), ...different.map(([key, value]) => `--set ${key}=${value}`)].join(' ');
    this.reset.disabled = different.length === 0;
  }

  async _copy() {
    let done = true;
    try {
      await navigator.clipboard.writeText(this.command.textContent);
    } catch {
      // Not allowed here, so select it for copying by hand.
      done = false;
      getSelection().selectAllChildren(this.command);
    }
    this.copy.textContent = done ? 'Copied' : 'Press Ctrl+C';
    clearTimeout(this._later);
    this._later = setTimeout(() => { this.copy.textContent = 'Copy'; }, 2000);
  }
}

/** The settings that differ from the usual ones, in words. */
export const inWords = (settings) => ITEMS.filter((i) => settings[i.key] !== i.value).map((i) => `${i.label.replace(/ \(.*\)/, '').toLowerCase()} ${settings[i.key]}${i.unit ? ` ${i.unit}` : ''}`).join(', ');
