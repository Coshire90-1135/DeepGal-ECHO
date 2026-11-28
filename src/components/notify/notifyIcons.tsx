/** v1.2.0：通知界面私有图标（不进 base/icons.tsx，避免污染公共图标表） */

export const NotifyBackIcon = ({ size = 20 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden
  >
    <path
      d="M12.5 4.5 7 10l5.5 5.5"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

export const NotifyMoreIcon = ({ size = 18 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 18 18"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden
  >
    <circle cx="4" cy="9" r="1.4" fill="currentColor" />
    <circle cx="9" cy="9" r="1.4" fill="currentColor" />
    <circle cx="14" cy="9" r="1.4" fill="currentColor" />
  </svg>
)

export const NotifyBellIcon = ({ size = 16 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden
  >
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M8 1.3a4.2 4.2 0 0 0-4.2 4.2v2.4L2.5 10.5c-.3.5.1 1.1.7 1.1h9.6c.6 0 1-.6.7-1.1l-1.3-2.6V5.5A4.2 4.2 0 0 0 8 1.3Z"
      fill="currentColor"
    />
    <path d="M6.2 12.5a1.8 1.8 0 0 0 3.6 0H6.2Z" fill="currentColor" />
  </svg>
)
