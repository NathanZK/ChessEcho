/*
 * The action trace, shared by every runner (#967). A runner records what it did as trace entries; replay performs the
 * same entries again without the runner, so a finding is reproduced from its trace, not only from its seed.
 *
 * A target is recorded by its DOM path plus a label, captured before the event is dispatched. Replay resolves the
 * path, checks the label, and reports the first entry whose target is missing or different: the first divergence.
 */

/** Where a recorded event went: DOM path from <html>, tag, label, and the control it belongs to (with its path), if any. */
export type Target = { path: string; tag: string; label: string; control?: string; controlPath?: string; disabled?: boolean };

export type TraceEntry = { burst: number } & (
  | { kind: 'pointer'; type: string; x: number; y: number; target: Target; candidates?: number }
  | { kind: 'fill'; target: Target; value: string; result: string }
  | { kind: 'scroll'; x: number; y: number }
  | { kind: 'miss'; species: string }
  | { kind: 'domain'; op: 'move'; from: string; to: string; san: string }
  | { kind: 'restart'; url: string }
  /** An action the harness took itself: the retry of an error state, after a burst. Replays take it again, not from here. */
  | { kind: 'harness'; action: 'retry'; name: string }
);

/** Controls a runner must never use, each with its reason. Both runners and replay obey the same list. */
export const EXCLUSIONS: { pattern: string; reason: string }[] = [
  { pattern: '^(sign out|log out)', reason: 'ends the session the lane needs; sign-in journeys are not explored here' },
  { pattern: '^disconnect', reason: 'deletes the lane’s account data and traps the remaining budget in an empty app' },
];

/**
 * Installs `window.__explore` in every document of the page. Runs in the browser, so it is self-contained.
 * It must be passed to `page.addInitScript` before the first navigation.
 */
export function installPageHelpers(exclusions: { pattern: string; reason: string }[]): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the browser global the runners share
  const w = window as any;
  if (w.__explore) return;
  const CONTROL = 'button,a,input,select,textarea,label,summary,[role="button"],[role="tab"],[role="menuitem"],[data-square]';
  const clean = (text: string | null | undefined) => (text ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const labelOf = (el: Element): string => {
    const input = el as HTMLInputElement;
    const own = el.getAttribute('aria-label') || el.getAttribute('data-testid') || el.getAttribute('data-square') || input.name;
    if (own) return clean(own);
    if (input.labels?.length) return clean(input.labels[0].textContent);
    return el.matches('button,a,label,summary,option,[role="button"],[role="tab"],[role="menuitem"]') ? clean(el.textContent) : '';
  };
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    for (let e: Element | null = el; e?.parentElement; e = e.parentElement) {
      const tag = e.tagName;
      const index = [...e.parentElement.children].filter((c) => c.tagName === tag).indexOf(e) + 1;
      parts.unshift(`${tag.toLowerCase()}:nth-of-type(${index})`);
    }
    return parts.join(' > ');
  };
  const describe = (el: Element) => `${el.tagName.toLowerCase()} ${labelOf(el)}`.trim();
  const target = (el: Element) => {
    const control = el.closest(CONTROL);
    return {
      path: pathOf(el),
      tag: el.tagName.toLowerCase(),
      label: labelOf(el),
      control: control ? describe(control) : undefined,
      controlPath: control ? pathOf(control) : undefined,
      disabled: control ? (control as HTMLButtonElement).disabled === true : undefined,
    };
  };
  const resolve = (t: { path: string; tag: string; label: string }): Element | null => {
    const el = t.path ? document.documentElement.querySelector(`:scope > ${t.path}`) : document.documentElement;
    return el && el.tagName.toLowerCase() === t.tag && labelOf(el) === t.label ? el : null;
  };
  /** The recorded control, when the element itself is gone (React re-creates a piece's SVG, not its square). */
  const resolveControl = (t: { control?: string; controlPath?: string }): Element | null => {
    if (!t.controlPath) return null;
    const el = document.documentElement.querySelector(`:scope > ${t.controlPath}`);
    return el && describe(el) === t.control ? el : null;
  };
  /** The reason a runner may not touch this element, or '' when it may. */
  const excluded = (el: Element): string => {
    const link = el.closest('a');
    if (link && (link.target === '_blank' || link.origin !== location.origin)) return 'leaves the application';
    const control = el.closest('button,a,[role="button"],[role="menuitem"]');
    const name = clean(control?.getAttribute('aria-label') || control?.textContent).toLowerCase();
    return exclusions.find((x) => new RegExp(x.pattern, 'i').test(name))?.reason ?? '';
  };
  // The same synthetic events Gremlins dispatches, so a replay sends what the run sent.
  const pointer = (el: Element, type: string, x: number, y: number) => {
    const evt = document.createEvent('MouseEvents');
    evt.initMouseEvent(type, true, true, window, 0, 0, 0, x, y, false, false, false, false, 0, null);
    el.dispatchEvent(evt);
  };
  const fill = (el: Element, value: string, result: string) => {
    if (el.matches('input[type="radio"],input[type="checkbox"]')) return pointer(el, 'click', 0, 0);
    if (el.matches('select')) {
      el.querySelectorAll('option').forEach((o) => { o.selected = o.value === value; });
      return;
    }
    const input = el as HTMLInputElement;
    const proto = el.matches('textarea') ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const last = input.value;
    input.value = result;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, result);
    (input as unknown as { _valueTracker?: { setValue(v: string): void } })._valueTracker?.setValue(last);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  w.__explore = { CONTROL, target, resolve, resolveControl, excluded, pointer, fill };
}
