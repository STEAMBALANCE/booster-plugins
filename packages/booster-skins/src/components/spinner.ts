// Inline spinner for a button whose action is running (buy, show more): the
// button stays disabled and says it is busy instead of just greying out.

export function buildSpinner(): HTMLElement {
  const spinner = document.createElement('span');
  spinner.className = 'booster-skins-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  return spinner;
}

/** Marks a (disabled) button as busy: spinner first, `aria-busy` for AT. */
export function markButtonBusy(button: HTMLButtonElement): void {
  button.setAttribute('aria-busy', 'true');
  button.insertBefore(buildSpinner(), button.firstChild);
}
