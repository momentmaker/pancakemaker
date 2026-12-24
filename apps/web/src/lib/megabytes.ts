export const MEGABYTE = 1024 * 1024

export const megabytes = (bytes: number): string =>
  Math.round(bytes / MEGABYTE).toLocaleString('en-US')
