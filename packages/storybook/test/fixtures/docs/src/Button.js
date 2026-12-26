/** @param {{ label: string }} args */
export function Button({ label }) {
  const button = globalThis.document.createElement('button');
  button.textContent = label;
  return button;
}
