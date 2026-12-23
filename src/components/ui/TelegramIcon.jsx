export default function TelegramIcon({ size = 18, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M21.944 4.667a1.5 1.5 0 0 0-1.63-.257L2.684 11.79a1.15 1.15 0 0 0 .084 2.156l4.46 1.494 1.72 5.425a1.1 1.1 0 0 0 1.842.444l2.49-2.48 4.492 3.31a1.45 1.45 0 0 0 2.275-.87l2.99-15.17a1.5 1.5 0 0 0-1.093-1.432Zm-3.68 3.633-7.43 6.722a.75.75 0 0 0-.23.435l-.39 2.66-1.08-3.406a.75.75 0 0 1 .31-.854l8.42-5.915c.36-.252.76.192.4.358Z" />
    </svg>
  );
}
