import { Fragment, type ReactNode } from 'react';

/**
 * Commands · paths · branches (brief-28 §3-6): allow line breaks only after a space, `/`, `_`, `-`, `.` or `→`
 * (a `<wbr>` after each), never inside a character run. Use with `.breakable` (no overflow-wrap: anywhere;
 * a token longer than the box scrolls inside that block only). Copying the text copies it unchanged.
 */
export function breakable(text: string): ReactNode {
  const parts = text.split(/(?<=[ /_\-.→])/);
  if (parts.length < 2) return text;
  return parts.map((p, i) => (
    <Fragment key={i}>
      {p}
      {i < parts.length - 1 && <wbr />}
    </Fragment>
  ));
}
