/** Small line icons drawn on a 20px grid, in the spirit of SF Symbols. Colour comes from currentColor. */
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

export const IconBoard = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="3" width="6" height="6" rx="1.6" />
    <rect x="11" y="3" width="6" height="6" rx="1.6" />
    <rect x="3" y="11" width="6" height="6" rx="1.6" />
    <rect x="11" y="11" width="6" height="6" rx="1.6" />
  </Svg>
);
export const IconThread = (p: P) => (
  <Svg {...p}>
    <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v5a2.5 2.5 0 0 1-2.5 2.5H9l-3.5 3v-3h0A1.5 1.5 0 0 1 4 11.5z" />
  </Svg>
);
export const IconPlus = (p: P) => (
  <Svg {...p}>
    <path d="M10 4v12M4 10h12" />
  </Svg>
);
export const IconStop = (p: P) => (
  <Svg {...p}>
    <rect x="5.5" y="5.5" width="9" height="9" rx="1.5" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconArchive = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="4" width="14" height="4" rx="1" />
    <path d="M4.5 8v7a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V8M8 11h4" />
  </Svg>
);
export const IconChevron = (p: P) => (
  <Svg {...p}>
    <path d="M8 5l5 5-5 5" />
  </Svg>
);
export const IconArrowUp = (p: P) => (
  <Svg {...p}>
    <path d="M10 15.5V4.5M5.5 9L10 4.5 14.5 9" strokeWidth={2} />
  </Svg>
);
export const IconCheck = (p: P) => (
  <Svg {...p}>
    <path d="M4.5 10.5l3.5 3.5 7.5-8" strokeWidth={2} />
  </Svg>
);
export const IconX = (p: P) => (
  <Svg {...p}>
    <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" strokeWidth={1.8} />
  </Svg>
);
export const IconExternal = (p: P) => (
  <Svg {...p}>
    <path d="M8 4.5H5.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V12M11 4.5h4.5V9M15.5 4.5L9 11" />
  </Svg>
);
export const IconRefresh = (p: P) => (
  <Svg {...p}>
    <path d="M15.5 9.5a5.5 5.5 0 1 1-1.6-3.9M15.5 3.5v3h-3" />
  </Svg>
);
/** A patch-cable plug: Connections. */
export const IconPlug = (p: P) => (
  <Svg {...p}>
    <path d="M7.5 3v3.5M12.5 3v3.5M5.5 6.5h9v2.5a4.5 4.5 0 0 1-9 0zM10 13.5V17" />
  </Svg>
);
/** Two people: bring in another agent. */
export const IconApps = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="3" width="6" height="6" rx="1.6" />
    <rect x="11" y="3" width="6" height="6" rx="1.6" />
    <rect x="3" y="11" width="6" height="6" rx="1.6" />
    <path d="M14 11.5v5M11.5 14h5" />
  </Svg>
);
export const IconUsers = (p: P) => (
  <Svg {...p}>
    <circle cx="7.5" cy="7" r="2.5" />
    <path d="M3 16c0-2.5 2-4.2 4.5-4.2S12 13.5 12 16" />
    <circle cx="13.5" cy="6.5" r="2" />
    <path d="M13.5 10.8c2 0 3.5 1.4 3.5 3.7" />
  </Svg>
);
export const IconBranch = (p: P) => (
  <Svg {...p}>
    <circle cx="6" cy="5" r="1.8" />
    <circle cx="6" cy="15" r="1.8" />
    <circle cx="14" cy="7" r="1.8" />
    <path d="M6 6.8v6.4M14 8.8c0 3-3 3.5-6.5 5" />
  </Svg>
);
export const IconPullRequest = (p: P) => (
  <Svg {...p}>
    <circle cx="6" cy="5" r="1.8" />
    <circle cx="6" cy="15" r="1.8" />
    <circle cx="14" cy="15" r="1.8" />
    <path d="M6 6.8v6.4M14 13.2V8.5a2 2 0 0 0-2-2H9.5M11 4.8L9.3 6.5 11 8.2" />
  </Svg>
);
export const IconWrench = (p: P) => (
  <Svg {...p}>
    <path d="M12.5 3.5a3.5 3.5 0 0 0-3.3 4.7L3.8 13.6a1.4 1.4 0 0 0 2 2l5.4-5.4a3.5 3.5 0 0 0 4.6-4.4l-2 2-1.8-.5-.5-1.8z" />
  </Svg>
);

export const IconDoc = (p: P) => (
  <Svg {...p}>
    <path d="M6 3h5.5L15 6.5V16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 3v4h4M8 11h5M8 14h3" />
  </Svg>
);

/** Filled status glyphs for the inbox, like the coloured symbols in System Settings. */
export function ToneGlyph({ tone }: { tone: string }) {
  const sym =
    tone === "bad" ? (
      <path d="M10 5.5v5.2M10 13.6v.4" stroke="#fff" strokeWidth={2.2} strokeLinecap="round" />
    ) : tone === "warn" ? (
      <path d="M10 6v4.6M10 13.4v.3" stroke="#fff" strokeWidth={2.2} strokeLinecap="round" />
    ) : tone === "ok" ? (
      <path d="M6.5 10.3l2.4 2.4 4.6-5" stroke="#fff" strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round" />
    ) : (
      <path d="M10 9.2v4.6M10 6.4v.3" stroke="#fff" strokeWidth={2.2} strokeLinecap="round" />
    );
  return (
    <svg width="22" height="22" viewBox="0 0 20 20" className={`glyph tone-${tone}`} aria-hidden="true">
      {tone === "warn" ? (
        <path d="M10 2.6c.5 0 .9.3 1.2.7l6.4 11.2c.5.9-.1 2-1.2 2H3.6c-1 0-1.7-1.1-1.2-2L8.8 3.3c.3-.4.7-.7 1.2-.7z" fill="currentColor" />
      ) : (
        <rect x="1.5" y="1.5" width="17" height="17" rx="5" fill="currentColor" />
      )}
      {sym}
    </svg>
  );
}

export const IconSliders = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 6h7M14.5 6h2M3.5 14h2M9.5 14h7" />
    <circle cx="12.5" cy="6" r="2" />
    <circle cx="7.5" cy="14" r="2" />
  </Svg>
);
export const IconGrip = (p: P) => (
  <Svg {...p}>
    <path d="M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01" strokeWidth={2.4} />
  </Svg>
);
export const IconChevronDown = (p: P) => (
  <Svg {...p}>
    <path d="M5 8l5 5 5-5" />
  </Svg>
);
export const IconBolt = (p: P) => (
  <Svg {...p}>
    <path d="M11 2.5 4.5 11H10l-1 6.5L15.5 9H10z" fill="currentColor" stroke="none" />
  </Svg>
);
export const IconCommit = (p: P) => (
  <Svg {...p}>
    <circle cx="10" cy="10" r="3" />
    <path d="M2.5 10H7M13 10h4.5" />
  </Svg>
);
/** A clock with a turning arrow: seen before. */
export const IconHistory = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 10a6.5 6.5 0 1 0 1.9-4.6" />
    <path d="M3.5 3.5v3.2h3.2" />
    <path d="M10 6.5V10l2.5 1.6" />
  </Svg>
);
/** An arrow turning back: roll back. */
export const IconUndo = (p: P) => (
  <Svg {...p}>
    <path d="M7 5 3.5 8.5 7 12" />
    <path d="M3.5 8.5h8a4.5 4.5 0 0 1 0 9H9" />
  </Svg>
);
