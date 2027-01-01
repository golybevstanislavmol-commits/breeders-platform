// Clipboard access needs an explicit user gesture and can be refused by
// the browser. Keep the original text selectable in the fallback.
export async function copyText(value: string, field?: HTMLInputElement | HTMLTextAreaElement) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    if (field?.isConnected) {
      field.focus({ preventScroll: true });
      field.select();
      field.setSelectionRange(0, field.value.length);
    }
    return false;
  }
}
