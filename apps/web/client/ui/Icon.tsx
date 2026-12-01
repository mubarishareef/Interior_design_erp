// A small, consistent set of line icons (24px grid, 1.8 stroke, round caps), drawn for this app.
const P = {
  dashboard: 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  invoice: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7',
  proforma: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h3M9 17h7',
  credit: 'M6 3h9l4 4v14H6zM14 3v5h5M9 14h7',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  users: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M16 4.5a3.5 3.5 0 010 6.5M18.5 14.5c2 .8 3 2.6 3 5.5',
  cart: 'M4 5h2l2 10h9l2-7H7M10 19.5h.01M17 19.5h.01',
  wallet: 'M4 7h14a2 2 0 012 2v9a2 2 0 01-2 2H4zM4 7V6a2 2 0 012-2h11M16 14h2',
  bank: 'M3 10l9-6 9 6M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18',
  book: 'M5 4h12a2 2 0 012 2v14H7a2 2 0 01-2-2zM5 18a2 2 0 012-2h12M9 8h6',
  chart: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3',
  percent: 'M6 18L18 6M8 9a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM16 18a1.5 1.5 0 100-3 1.5 1.5 0 000 3z',
  folder: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z',
  id: 'M4 6h16v12H4zM8.5 11a1.8 1.8 0 100-3.6 1.8 1.8 0 000 3.6zM6 15.5c.5-1.4 1.6-2 2.5-2s2 .6 2.5 2M14 10h4M14 14h3',
  cash: 'M3 7h18v10H3zM12 14.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM6.5 10v4M17.5 10v4',
  car: 'M5 16v-5l2-5h10l2 5v5M3 16h18v2H3zM7.5 13h.01M16.5 13h.01M5 11h14',
  report: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3',
  sliders: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  menu: 'M4 7h16M4 12h16M4 17h16',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  x: 'M6 6l12 12M18 6L6 18',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  left: 'M15 6l-6 6 6 6',
  print: 'M7 9V4h10v5M7 17H5a1 1 0 01-1-1v-5a2 2 0 012-2h12a2 2 0 012 2v5a1 1 0 01-1 1h-2M7 14h10v6H7z',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
  upload: 'M12 16V5M7.5 9L12 4.5 16.5 9M5 20h14',
  clip: 'M20 11l-7.5 7.5a4.5 4.5 0 01-6.4-6.4L14 4.2a3 3 0 014.2 4.2l-7.8 7.8a1.5 1.5 0 01-2.1-2.1L12 7.5',
  alert: 'M12 4l9 16H3zM12 10v4M12 17.2v.01',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3',
  logout: 'M10 5H5v14h5M15 8l4 4-4 4M19 12H9',
  building: 'M5 21V4h9v17M14 9h5v12M8 8h3M8 12h3M8 16h3M3 21h18',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6',
  edit: 'M4 20l1-4L16.5 4.5a2 2 0 012.8 2.8L7.8 18.8zM14 7l3 3',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  filter: 'M4 5h16l-6 7v6l-4 2v-8z',
  dots: 'M6 12h.01M12 12h.01M18 12h.01',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 14.7a2.7 2.7 0 100-5.4 2.7 2.7 0 000 5.4z',
  shield: 'M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  refresh: 'M20 11a8 8 0 00-14.5-3.5M4 5v4h4M4 13a8 8 0 0014.5 3.5M20 19v-4h-4',
  info: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 11v6M12 7.8v.01',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  send: 'M4 12l16-8-6 17-3-7z',
  truck: 'M3 6h11v10H3zM14 10h4l3 3v3h-7zM7 19.5h.01M17 19.5h.01',
  scale: 'M12 4v16M5 20h14M5 8h14M7 8l-3 7a3 3 0 006 0zM17 8l-3 7a3 3 0 006 0z',
} as const;

export type IconName = keyof typeof P;

export function Icon({ name, className = 'icon', size }: { name: IconName; className?: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'dots' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round"
      className={className} width={size} height={size} aria-hidden="true"
    >
      <path d={P[name]} />
    </svg>
  );
}
