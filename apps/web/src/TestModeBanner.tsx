/**
 * Shown on every page (Section 0): nobody should ever mistake this for a real payments product.
 */
export function TestModeBanner() {
  return (
    <div
      role="status"
      className="w-full bg-amber-400 px-4 py-1.5 text-center text-sm font-semibold text-amber-950"
    >
      TEST MODE: no real money moves
    </div>
  );
}
