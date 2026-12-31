// The OpenCode mark, from the T3 Code icon set (dark-surface variant).
export function OpenCodeLogo({ size = 20, className = '' }) {
  return (
    <svg width={size} height={size * 1.25} viewBox="0 0 32 40" aria-hidden="true" className={className}>
      <path d="M24 32H8V16H24V32Z" fill="#4B4646" />
      <path d="M24 8H8V32H24V8ZM32 40H0V0H32V40Z" fill="#F1ECEC" />
    </svg>
  );
}
