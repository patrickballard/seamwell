/** Icons for the app shell: palette, sidebar, settings and usage. Same 20px grid and stroke as Icons.tsx. */
type P = { size?: number; className?: string };

function Svg({ size = 16, className, children }: P & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const IconSearch = (p: P) => (
  <Svg {...p}>
    <circle cx="8.5" cy="8.5" r="5" />
    <path d="M12.3 12.3 16.5 16.5" />
  </Svg>
);
export const IconGear = (p: P) => (
  <Svg {...p}>
    <circle cx="10" cy="10" r="2.5" />
    <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
  </Svg>
);
export const IconChart = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 16.5h13" />
    <rect x="4.5" y="10" width="2.6" height="4.5" rx="0.8" />
    <rect x="8.7" y="6.5" width="2.6" height="8" rx="0.8" />
    <rect x="12.9" y="3.5" width="2.6" height="11" rx="0.8" />
  </Svg>
);
export const IconPin = (p: P & { filled?: boolean }) => (
  <Svg {...p}>
    <path d="M7.5 3h5l-.8 4.2 2.8 2.8H5.5l2.8-2.8zM10 10v6.5" fill={p.filled ? "currentColor" : "none"} />
  </Svg>
);
export const IconPencil = (p: P) => (
  <Svg {...p}>
    <path d="M12.8 3.7a1.6 1.6 0 0 1 2.3 0l1.2 1.2a1.6 1.6 0 0 1 0 2.3L7.6 15.9 4 16.5l.6-3.6z" />
  </Svg>
);
export const IconKeyboard = (p: P) => (
  <Svg {...p}>
    <rect x="2.5" y="5" width="15" height="10" rx="2" />
    <path d="M5.5 8h.01M8.5 8h.01M11.5 8h.01M14.5 8h.01M5.5 11h.01M14.5 11h.01M8 11.5h4" strokeWidth={1.8} />
  </Svg>
);
export const IconBell = (p: P) => (
  <Svg {...p}>
    <path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 1.5h-13zM8.3 17a1.8 1.8 0 0 0 3.4 0" />
  </Svg>
);
export const IconFolder = (p: P) => (
  <Svg {...p}>
    <path d="M3 6a1.5 1.5 0 0 1 1.5-1.5h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 7.8v6.7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z" />
  </Svg>
);
export const IconReturn = (p: P) => (
  <Svg {...p}>
    <path d="M15.5 4.5v5a2 2 0 0 1-2 2h-9M7.5 8.5l-3 3 3 3" />
  </Svg>
);
