export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="1.5"
        y="1.5"
        width="21"
        height="21"
        rx="5"
        className="fill-[var(--btn-primary-bg)]"
      />
      <path
        d="M7 12.6L10.3 15.8L17.2 8.6"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="text-[var(--btn-primary-ink)]"
      />
      <circle cx="17.4" cy="16.2" r="1.4" className="fill-[#14b8a6]" />
    </svg>
  );
}
