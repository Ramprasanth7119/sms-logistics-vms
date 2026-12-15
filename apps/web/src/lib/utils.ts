import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

let rowSeq = 0;
/** A stable React key for a row added to an editable list (an index key mixes up rows on remove). */
export const rowKey = (): string => `row-${++rowSeq}`;
