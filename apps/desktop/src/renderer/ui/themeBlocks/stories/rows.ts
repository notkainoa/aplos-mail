/** Made-up rows the core side and the stand-in panel both draw. */
import type { RowProps } from '@aplos/contract/panels/kit';

export const ROWS: readonly RowProps[] = [
  {
    id: 'r1',
    primary: 'Ada Park',
    secondary: 'Plans for the offsite',
    meta: '9:41 AM',
    unread: true,
  },
  { id: 'r2', primary: 'Lumen Bank', secondary: 'Your statement is ready', meta: '8:02 AM' },
  { id: 'r3', primary: 'Rafe Ortiz', secondary: 'Photos from Saturday', meta: 'Mon' },
];
