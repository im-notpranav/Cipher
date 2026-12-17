/** Join class names, skipping falsy parts. */
export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')
