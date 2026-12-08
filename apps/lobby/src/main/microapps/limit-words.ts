// What the folder check and the copy say when a folder passes Lobby's limits, with the limit itself in it.

export function tooManyFiles(maxFiles: number): string {
  return `This folder has more than ${maxFiles.toLocaleString("en-US")} files.`;
}

export function tooLarge(maxBytes: number): string {
  const size = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB`
    : maxBytes >= 1024 ? `${Math.round(maxBytes / 1024)} KB` : `${maxBytes} bytes`;
  return `This folder is over ${size}.`;
}
