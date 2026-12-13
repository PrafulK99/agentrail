// Hands a fetched file to the browser to save. The link is in the document
// while it is clicked, and its address is released only after the click has
// been handled, so a browser that reads it late still has it.
export function saveFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
