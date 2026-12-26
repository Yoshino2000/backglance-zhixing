// Backglance shows plugin pages in a sandbox without forms, so the browser never fires `submit`.
// This does what the browser would: check the fields, then fire the event the page listens to.
function submit(form: HTMLFormElement, submitter: HTMLElement | null) {
  if (!form.noValidate && !form.reportValidity()) return;
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
}

export function enableForms(root: Document) {
  // Pressing Enter in a field also arrives here: the browser clicks the form's submit button
  root.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button, input") : null;
    if (event.defaultPrevented || !(button instanceof HTMLButtonElement || button instanceof HTMLInputElement)) return;
    if (button.type !== "submit" || button.disabled || !button.form) return;
    event.preventDefault();
    submit(button.form, button);
  });
  // A form without a submit button is submitted by Enter in its only text field
  root.addEventListener("keydown", event => {
    const field = event.target;
    if (event.key !== "Enter" || event.isComposing || event.defaultPrevented || !(field instanceof HTMLInputElement) || !field.form) return;
    if (["checkbox", "radio", "button", "reset", "submit", "file", "color", "range"].includes(field.type)) return;
    if (field.form.querySelector("button:not([type=button]):not([type=reset]), input[type=submit]")) return;
    event.preventDefault();
    submit(field.form, null);
  });
}
